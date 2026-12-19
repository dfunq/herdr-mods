"""Voice: where dictated text goes, the [voice] prefix, the cancel window, the helper's supervision, the settings only
the web UI changes, and the helper's segmenting and transcription on a recorded WAV. No microphone, no live herdr: the
view, the document and hc's terminal list are built here, and hc is patched.
Run: python3 -m unittest discover -s plugin/daemon -k voice"""
import array
import copy
import io
import json
import os
import stat
import subprocess
import sys
import tempfile
import threading
import time
import unittest
import wave
from contextlib import redirect_stdout
from unittest import mock

HERE = os.path.dirname(os.path.abspath(__file__))
VOICE = os.path.join(os.path.dirname(os.path.dirname(HERE)), "_home", ".herdr-voice")
sys.path.insert(0, VOICE)
# Never the real hc (it would type into your own terminals), never peerlink's files, and a scratch folder.
os.environ["HERDR_VOICE_HC"] = ""
os.environ["HERDR_VOICE_PEERLINK"] = "0"
os.environ["HERDR_VOICE_HOME"] = tempfile.mkdtemp(prefix="herdr-voice-test-")
import voicehost as d  # noqa: E402
import voice  # noqa: E402
import dictate as helper  # noqa: E402

SPEECH = os.path.join(HERE, "testdata", "speech.wav")  # five seconds of recorded speech, 16 kHz mono


def scratch_home():
    tmp = os.path.realpath(tempfile.gettempdir())
    home = os.path.realpath(d.HOME)
    if home == os.path.realpath(os.path.expanduser("~/.peerlink")) or not home.startswith(tmp + os.sep):
        raise RuntimeError(f"refusing to run voice tests against {home}: not a scratch home")


def view(space="sp1", tab="tb1", pane="pa"):
    return {"active": space, "spaces": {space: tab}, "tabs": {tab: {"focused": pane}}}


def doc():
    """sp1: tb1 holds an agent (pa) and a shell (pb); tb2 is a board (a mod pane, no terminal)."""
    return {"spaces": [{"id": "sp1", "name": "work", "tabs": [
        {"id": "tb1", "root": {"id": "r1", "children": [
            {"id": "pa", "content": {"terminal": "t1"}}, {"id": "pb", "content": {"terminal": "t2"}}]}},
        {"id": "tb2", "root": {"id": "pm", "content": {"mod": "board"}}},
        {"id": "tb3", "root": {"id": "pc", "content": {"terminal": "t3"}}}]}]}


TERMS = [{"address": "t1", "agent": "claude-code", "state": "live", "where": "work / api"},
         {"address": "t2", "state": "live", "where": "work / api"},
         {"address": "t3", "agent": "cursor", "state": "live", "where": "work / web"}]


class TargetTest(unittest.TestCase):
    def test_the_focused_agent_tab_is_the_target(self):
        t = voice.resolve_target(view(), doc(), TERMS)
        self.assertEqual((t["terminal"], t["name"], t["agent"]), ("t1", "work / api", "claude-code"))

    def test_a_cursor_tab_is_an_agent_too(self):
        self.assertEqual(voice.resolve_target(view(tab="tb3", pane="pc"), doc(), TERMS)["terminal"], "t3")

    def test_a_shell_gets_nothing(self):
        t = voice.resolve_target(view(pane="pb"), doc(), TERMS)
        self.assertEqual(t["error"], voice.NO_AGENT)
        self.assertNotIn("name", t)

    def test_a_board_or_file_pane_gets_nothing(self):
        self.assertEqual(voice.resolve_target(view(tab="tb2", pane="pm"), doc(), TERMS)["error"], voice.NO_AGENT)

    def test_a_finished_agent_gets_nothing(self):
        gone = [dict(TERMS[0], state="finished")] + TERMS[1:]
        self.assertEqual(voice.resolve_target(view(), doc(), gone)["error"], voice.NO_AGENT)

    def test_nothing_in_focus(self):
        self.assertIn("error", voice.resolve_target({}, doc(), TERMS))
        self.assertIn("error", voice.resolve_target(view(), None, TERMS))


class Sends:
    """hc, patched: each send's argv. `hc ls` answers with TERMS and the status set in self.status."""

    def __init__(self):
        self.argv = []  # each send that typed, without its `--if <status> --json` (that's in self.guarded)
        self.guarded = []  # for each send in self.argv, the status it went with --if (None without)
        self.refused = []  # sends hc held back: --if <status> when the status was another
        self.done = threading.Event()
        self.status = {}  # terminal -> hc status (idle when not set); a terminal set to None is gone
        self.ls_fails = False  # `hc ls` errors
        self.race = {}  # terminal -> status it turns to between the look (hc ls) and the send, once
        self.ls_reads = 0
        self.flip = {}  # terminal -> (n, record changes): from the n+1th `hc ls` on, its record has these changes

    def run(self, argv, **kw):
        if argv[1:2] == ["ls"]:
            if self.ls_fails:
                raise subprocess.TimeoutExpired(argv, 10)
            self.ls_reads += 1
            for term, (n, change) in list(self.flip.items()):
                if self.ls_reads > n:
                    self.status[term] = change.get("status", self.status.get(term, "idle"))
            terms = [dict(t, status=self.status.get(t["address"], "idle"),
                          **{k: v for k, v in self.flip.get(t["address"], (0, {}))[1].items() if k != "status"
                             and self.ls_reads > self.flip[t["address"]][0]})
                     for t in TERMS if self.status.get(t["address"], "idle") is not None]
            return subprocess.CompletedProcess(argv, 0, json.dumps(terms), "")
        argv = list(argv)
        guarded = None
        if argv[2:3] == ["--if"] and argv[4:5] == ["--json"]:
            guarded = argv[3]
            del argv[2:5]
        if argv[2] in self.race:
            self.status[argv[2]] = self.race.pop(argv[2])
        status = self.status.get(argv[2], "idle")
        if guarded and status != guarded:
            self.refused.append(argv)
            err = {"error": {"kind": "status_mismatch", "message": f"{argv[2]} is {status}, not {guarded}"}}
            return subprocess.CompletedProcess(argv, 10, json.dumps(err), "")
        self.guarded.append(guarded)
        self.argv.append(argv)
        self.done.set()
        return subprocess.CompletedProcess(argv, 0, "", "")


class HeardTest(unittest.TestCase):
    def setUp(self):
        scratch_home()
        kept = copy.deepcopy(d.config)
        self.addCleanup(lambda: (d.config.clear(), d.config.update(kept)))
        d.config["voice_send_delay"] = 0.3
        d.config["voice_trigger"] = "always"  # these test where text goes; WakeTest tests what is let through
        self.sends = Sends()
        for p in (mock.patch.object(voice.subprocess, "run", self.sends.run),
                  mock.patch.object(d, "find_hc", lambda: "/bin/hc"),
                  mock.patch.object(voice, "QUEUE_POLL_S", 0.05)):
            p.start()
            self.addCleanup(p.stop)
        voice.state.update(pending=None, target=None, last=None, hearing=False, queued={})
        voice._locked.clear()
        self.target = voice.resolve_target(view(), doc(), TERMS)

    def hold_window(self):
        """A send window no stalled runner can outrun: the test fires the send itself with fire()."""
        d.config["voice_send_delay"] = 60

    def fire(self):
        """The waiting text's window runs out now."""
        with voice._lock:
            pend = voice.state["pending"]
            pend["until"] = 0
            pid = pend["id"]
        voice._due(pid)

    def wait_send(self, n=1, timeout=3):
        end = time.time() + timeout
        while len(self.sends.argv) < n and time.time() < end:
            time.sleep(0.02)
        return self.sends.argv

    def test_sent_with_the_voice_prefix_after_the_window(self):
        self.hold_window()
        voice.heard("run the tests", self.target)
        self.assertEqual(self.sends.argv, [], "nothing is sent inside the cancel window")
        self.assertEqual(voice.snapshot()["pending"]["text"], "run the tests")
        self.fire()
        self.assertEqual(self.wait_send(), [["/bin/hc", "send", "t1", "[voice] run the tests"]])
        self.assertIsNone(voice.state["pending"])
        end = time.time() + 3  # the send is recorded just after hc returns
        while not voice.state["last"] and time.time() < end:
            time.sleep(0.02)
        self.assertTrue(voice.state["last"]["ok"])

    def test_esc_cancels_inside_the_window(self):
        self.hold_window()
        voice.heard("delete the branch", self.target)
        self.assertTrue(voice.cancel())
        time.sleep(0.2)
        self.assertEqual(self.sends.argv, [])
        self.assertTrue(voice.state["last"]["cancelled"])

    def test_saying_cancel_cancels(self):
        self.hold_window()
        voice.heard("delete the branch", self.target)
        voice.heard("Cancel.", self.target)
        time.sleep(0.2)
        self.assertEqual(self.sends.argv, [])

    def test_a_non_agent_tab_gets_nothing(self):
        shell = voice.resolve_target(view(pane="pb"), doc(), TERMS)
        # heard() records the drop itself. Read what it set, not voice.state afterwards: an earlier test's send
        # finishing on another thread can overwrite state["last"] at any moment on a slow runner.
        lasts, real_set = [], voice._set
        def spy(**kw):
            if threading.current_thread() is me and "last" in kw:
                lasts.append(kw["last"])
            return real_set(**kw)
        me = threading.current_thread()
        with mock.patch.object(voice, "_set", spy):
            self.assertIsNone(voice.heard("ls -la", shell))
        self.assertEqual([x.get("error") for x in lasts], [voice.NO_AGENT])
        time.sleep(0.5)
        self.assertNotIn(["/bin/hc", "send", "pb", "[voice] ls -la"], self.sends.argv)
        self.assertFalse(any("ls -la" in " ".join(a) for a in self.sends.argv), self.sends.argv)

    def test_more_speech_to_the_same_tab_joins_and_waits_again(self):
        self.hold_window()
        voice.heard("and so", self.target)
        first = voice.state["pending"]["until"]
        voice.heard("my fellow Americans", self.target)
        pend = voice.state["pending"]
        self.assertEqual(pend["text"], "and so my fellow Americans")
        self.assertGreaterEqual(pend["until"], first, "the window started again")
        self.assertEqual(self.sends.argv, [])
        self.fire()
        self.assertEqual(self.wait_send(), [["/bin/hc", "send", "t1", "[voice] and so my fellow Americans"]])

    def test_speech_to_another_tab_sends_the_waiting_one_to_its_own_tab(self):
        self.hold_window()
        other = voice.resolve_target(view(tab="tb3", pane="pc"), doc(), TERMS)
        voice.heard("first", self.target)
        voice.heard("second", other)
        self.fire()
        sent = self.wait_send(2)
        self.assertIn(["/bin/hc", "send", "t1", "[voice] first"], sent)
        self.assertIn(["/bin/hc", "send", "t3", "[voice] second"], sent)

    def test_with_the_window_off_it_goes_at_once(self):
        d.config["voice_send_delay"] = 0
        voice.heard("status please", self.target)
        self.assertTrue(self.sends.done.wait(1))
        self.assertEqual(self.sends.argv, [["/bin/hc", "send", "t1", "[voice] status please"]])

    def test_the_target_is_locked_when_speech_starts(self):
        # Focus moves to the shell while still speaking: the text still goes to the agent focused at the start.
        with mock.patch.object(voice, "gather", lambda: (view(), doc(), TERMS)):
            voice.on_event({"event": "speech"})
        self.assertEqual(voice.state["target"]["terminal"], "t1")
        with mock.patch.object(voice, "gather", lambda: (view(pane="pb"), doc(), TERMS)):
            voice.on_event({"event": "text", "text": "keep going"})
        self.assertEqual(self.wait_send(), [["/bin/hc", "send", "t1", "[voice] keep going"]])

    def test_each_utterance_keeps_the_tab_locked_at_its_own_start(self):
        # Utterance 2 starts (in another tab) before utterance 1's text has come back from whisper: 1 still goes to
        # its own tab, and 2 to its own, even when 2's text arrives first.
        d.config["voice_send_delay"] = 0
        with mock.patch.object(voice, "gather", lambda: (view(), doc(), TERMS)):
            voice.on_event({"event": "speech", "id": 1})
        with mock.patch.object(voice, "gather", lambda: (view(tab="tb3", pane="pc"), doc(), TERMS)):
            voice.on_event({"event": "speech", "id": 2})
        with mock.patch.object(voice, "gather", lambda: (view(pane="pb"), doc(), TERMS)):
            voice.on_event({"event": "text", "id": 2, "text": "second"})
            voice.on_event({"event": "text", "id": 1, "text": "first"})
        sent = self.wait_send(2)
        self.assertEqual(sorted(map(tuple, sent)), [("/bin/hc", "send", "t1", "[voice] first"),
                                                     ("/bin/hc", "send", "t3", "[voice] second")])
        self.assertEqual(voice._locked, {})

    def test_interleaved_speech_and_text_in_order(self):
        self.hold_window()
        # speech1, speech2, text1, text2: the order the helper writes them when you speak again during transcribing.
        with mock.patch.object(voice, "gather", lambda: (view(), doc(), TERMS)):
            voice.on_event({"event": "speech", "id": 7})
        with mock.patch.object(voice, "gather", lambda: (view(tab="tb3", pane="pc"), doc(), TERMS)):
            voice.on_event({"event": "speech", "id": 8})
        voice.on_event({"event": "text", "id": 7, "text": "one"})
        self.assertEqual(voice.state["pending"]["target"]["terminal"], "t1")
        self.assertTrue(voice.state["hearing"], "utterance 8 is still being heard")
        voice.on_event({"event": "silence", "id": 8})
        self.assertFalse(voice.state["hearing"])
        self.fire()
        self.assertEqual(self.wait_send(), [["/bin/hc", "send", "t1", "[voice] one"]])

    def test_text_whose_speech_never_came_goes_nowhere(self):
        voice._locked.clear()
        voice.on_event({"event": "text", "id": 99, "text": "orphan words"})
        time.sleep(0.5)
        self.assertEqual(self.sends.argv, [])
        self.assertEqual(voice.state["last"]["error"], voice.NO_AGENT)

    def test_an_utterance_that_failed_forgets_its_target(self):
        with mock.patch.object(voice, "gather", lambda: (view(), doc(), TERMS)):
            voice.on_event({"event": "speech", "id": 3})
        voice.on_event({"event": "error", "id": 3, "error": "whisper-cli failed"})
        self.assertEqual(voice._locked, {})

    def test_a_sentence_with_pauses_is_one_send(self):
        # Seen live: "I don't like using escape because that's gonna cancel" / "ongoing" / "thing." went as three
        # sends, because each piece's text came back from whisper after the previous piece's window had run out.
        # While the next piece to the same tab is still being heard or transcribed, the waiting text holds for it.
        # The window runs out (fire) while piece 2 and then piece 3 are still being transcribed: no send then.
        self.hold_window()
        with mock.patch.object(voice, "gather", lambda: (view(), doc(), TERMS)):
            voice.on_event({"event": "speech", "id": 1})
            voice.on_event({"event": "text", "id": 1, "text": "that's gonna cancel"})
            voice.on_event({"event": "speech", "id": 2})
            self.fire()  # whisper is slow on piece 2: well past the window
            self.assertEqual(self.sends.argv, [], "held while piece 2 isn't text yet")
            voice.on_event({"event": "text", "id": 2, "text": "the ongoing"})
            voice.on_event({"event": "speech", "id": 3})
            self.fire()
            self.assertEqual(self.sends.argv, [], "held while piece 3 isn't text yet")
            voice.on_event({"event": "text", "id": 3, "text": "thing."})
        self.fire()
        self.assertEqual(self.wait_send(), [["/bin/hc", "send", "t1", "[voice] that's gonna cancel the ongoing thing."]])
        time.sleep(0.3)
        self.assertEqual(len(self.sends.argv), 1)

    def test_speech_to_another_tab_doesnt_hold_this_one(self):
        d.config["voice_send_delay"] = 0.2
        with mock.patch.object(voice, "gather", lambda: (view(), doc(), TERMS)):
            voice.on_event({"event": "speech", "id": 1})
            voice.on_event({"event": "text", "id": 1, "text": "first"})
        with mock.patch.object(voice, "gather", lambda: (view(tab="tb3", pane="pc"), doc(), TERMS)):
            voice.on_event({"event": "speech", "id": 2})
        self.assertEqual(self.wait_send(), [["/bin/hc", "send", "t1", "[voice] first"]])

    def test_a_working_agent_is_typed_into_at_once(self):
        # Mid-turn, Claude Code queues typed text itself: sent right away, guarded by hc send --if working.
        self.sends.status["t1"] = "working"
        d.config["voice_send_delay"] = 0
        voice.heard("also check the logs", self.target)
        self.assertEqual(self.wait_send(), [["/bin/hc", "send", "t1", "[voice] also check the logs"]])
        self.assertEqual(self.sends.guarded, ["working"])
        self.assertEqual(voice.snapshot()["queued"], [])

    def test_a_dialog_is_never_typed_into(self):
        # A permission dialog (blocked): the text waits, shown as queued, and goes once the agent can take it.
        self.sends.status["t1"] = "blocked"
        d.config["voice_send_delay"] = 0
        voice.heard("also check the logs", self.target)
        self.assertTrue(self.wait_for(lambda: voice.state["queued"]))
        time.sleep(0.3)
        self.assertEqual(self.sends.argv, [], "nothing typed into a dialog")
        snap = voice.snapshot()
        self.assertEqual([(q["to"], q["text"]) for q in snap["queued"]], [("work / api", "also check the logs")])
        voice.heard("and the tests", self.target)  # more for the same tab joins what waits
        time.sleep(0.3)
        self.assertEqual(self.sends.argv, [])
        self.sends.status["t1"] = "working"  # the dialog was answered and the turn goes on: sent now
        self.assertEqual(self.wait_send(), [["/bin/hc", "send", "t1", "[voice] also check the logs and the tests"]])
        self.assertEqual(self.sends.guarded, ["working"])
        self.assertEqual(voice.snapshot()["queued"], [])

    def test_a_dialog_that_opens_before_the_send_is_not_typed_into(self):
        # hc ls says working, but a permission dialog opens before hc send: hc refuses (--if working), it waits.
        d.config["voice_send_delay"] = 0
        self.sends.status["t1"] = "working"
        self.sends.race["t1"] = "blocked"
        voice.heard("after this", self.target)
        self.assertTrue(self.wait_for(lambda: self.sends.refused))
        self.assertTrue(self.wait_for(lambda: voice.state["queued"]))
        time.sleep(0.3)
        self.assertEqual(self.sends.argv, [])
        self.sends.status["t1"] = "idle"
        self.assertEqual(self.wait_send(), [["/bin/hc", "send", "t1", "[voice] after this"]])
        self.assertEqual(self.sends.guarded, ["idle"])

    def test_a_queued_text_for_a_tab_that_closed_says_so(self):
        self.sends.status["t1"] = "blocked"
        d.config["voice_send_delay"] = 0
        voice.heard("one more thing", self.target)
        time.sleep(0.2)
        self.sends.status["t1"] = None
        end = time.time() + 3
        while not (voice.state["last"] or {}).get("error") and time.time() < end:
            time.sleep(0.02)
        self.assertEqual(self.sends.argv, [])
        self.assertEqual((voice.state["last"]["ok"], voice.state["last"]["error"]), (False, "the agent's tab closed"))

    def test_cancel_drops_a_queued_text(self):
        self.sends.status["t1"] = "blocked"
        d.config["voice_send_delay"] = 0
        voice.heard("never mind this", self.target)
        end = time.time() + 2
        while not voice.state["queued"] and time.time() < end:
            time.sleep(0.02)
        self.assertTrue(voice.cancel("click"))
        self.sends.status["t1"] = "idle"
        time.sleep(0.4)
        self.assertEqual(self.sends.argv, [])
        self.assertTrue(voice.state["last"]["cancelled"])

    def wait_for(self, cond, timeout=3):
        end = time.time() + timeout
        while not cond() and time.time() < end:
            time.sleep(0.02)
        return cond()

    def test_an_idle_agent_is_sent_to_only_if_still_idle(self):
        d.config["voice_send_delay"] = 0
        voice.heard("go", self.target)
        self.assertEqual(self.wait_send(), [["/bin/hc", "send", "t1", "[voice] go"]])
        self.assertEqual(self.sends.guarded, ["idle"], "idle goes through hc send --if idle")

    def test_a_status_hc_cant_give_counts_as_busy(self):
        # hc ls errors (or answers without a status): fail closed, the text waits instead of being typed.
        for broken in ("ls fails", "no status"):
            with self.subTest(broken):
                self.sends = Sends()
                voice.state.update(last=None, queued={})
                with mock.patch.object(voice.subprocess, "run", self.sends.run):
                    if broken == "ls fails":
                        self.sends.ls_fails = True
                    else:
                        self.sends.status["t1"] = ""
                    self.assertEqual(voice.terminal_status("t1"), "unknown")
                    d.config["voice_send_delay"] = 0
                    voice.heard("hold on", self.target)
                    self.assertTrue(self.wait_for(lambda: voice.state["queued"]))
                    time.sleep(0.3)
                    self.assertEqual(self.sends.argv, [], "nothing typed while hc can't say")
                    self.sends.ls_fails = False
                    self.sends.status["t1"] = "idle"
                    self.assertEqual(self.wait_send(), [["/bin/hc", "send", "t1", "[voice] hold on"]])

    def test_a_turn_that_starts_before_the_send_gets_it_mid_turn(self):
        # hc ls says idle, but a turn starts before hc send: hc refuses (--if idle), and it goes as --if working.
        d.config["voice_send_delay"] = 0
        self.sends.race["t1"] = "working"
        voice.heard("after this", self.target)
        self.assertEqual(self.wait_send(), [["/bin/hc", "send", "t1", "[voice] after this"]])
        self.assertEqual(len(self.sends.refused), 1)
        self.assertEqual(self.sends.guarded, ["working"])
        self.assertTrue(self.wait_for(lambda: voice.snapshot()["queued"] == []))

    def test_a_queued_text_refused_at_the_dialogs_end_waits_again(self):
        # Queued behind a dialog; it closes, but another opens before the send: requeued, sent once later.
        d.config["voice_send_delay"] = 0
        self.sends.status["t1"] = "blocked"
        voice.heard("one", self.target)
        self.assertTrue(self.wait_for(lambda: voice.state["queued"]))
        self.sends.race["t1"] = "blocked"
        self.sends.status["t1"] = "idle"
        self.assertTrue(self.wait_for(lambda: self.sends.refused))
        voice.heard("two", self.target)  # joins what waits, after it
        time.sleep(0.3)
        self.assertEqual(self.sends.argv, [])
        self.sends.status["t1"] = "idle"
        self.assertEqual(self.wait_send(), [["/bin/hc", "send", "t1", "[voice] one two"]])
        time.sleep(0.2)
        self.assertEqual(len(self.sends.argv), 1, "sent once")

    def test_a_done_agent_is_sent_to(self):
        # hc's --if can't name done (a finished turn not looked at yet), so it goes without the guard.
        d.config["voice_send_delay"] = 0
        self.sends.status["t1"] = "done"
        voice.heard("next", self.target)
        self.assertEqual(self.wait_send(), [["/bin/hc", "send", "t1", "[voice] next"]])
        self.assertEqual(self.sends.guarded, [None])

    def test_a_done_agent_that_exits_before_the_send_gets_nothing(self):
        # hc can't guard a send to done (herdr-core#154), so hc ls is read again right before it. Here the agent
        # exits between the two reads (its terminal is a bare shell now): nothing is typed, the text is queued.
        d.config["voice_send_delay"] = 0
        self.sends.status["t1"] = "done"
        self.sends.flip["t1"] = (1, {"status": "exited", "agent": ""})
        voice.heard("next", self.target)
        self.assertTrue(self.wait_for(lambda: voice.state["queued"].get("t1")))
        # Read 1 found done, read 2 found it exited; two more are the queue looking again.
        self.assertTrue(self.wait_for(lambda: self.sends.ls_reads >= 4))
        self.assertEqual(self.sends.argv, [], "nothing typed into the shell left behind")
        self.assertEqual(self.sends.refused, [])
        self.assertTrue(voice.cancel("click"))

    def test_a_done_agent_replaced_by_another_program_gets_nothing(self):
        # Still done on the second read, but another agent program runs there now: not the agent it was meant for.
        d.config["voice_send_delay"] = 0
        self.sends.status["t1"] = "done"
        self.sends.flip["t1"] = (1, {"agent": "cursor"})
        voice.heard("next", self.target)
        self.assertTrue(self.wait_for(lambda: voice.state["queued"].get("t1")))
        self.assertTrue(self.wait_for(lambda: self.sends.ls_reads >= 6), "the queue keeps looking")
        self.assertEqual(self.sends.argv, [])
        self.assertTrue(voice.cancel("click"))

    def cancel_during_the_second_look(self, still_done):
        """A queued text whose agent turns done, with a cancel click while hc ls is being read again."""
        d.config["voice_send_delay"] = 0
        self.sends.status["t1"] = "blocked"
        voice.heard("scrap this", self.target)
        self.assertTrue(self.wait_for(lambda: voice.state["queued"].get("t1")))
        clicks = []
        def look(target):
            if not clicks:
                clicks.append(voice.cancel("click"))
            return still_done
        with mock.patch.object(voice, "_still_done", look):
            self.sends.status["t1"] = "done"
            self.assertTrue(self.wait_for(lambda: clicks))
            time.sleep(0.3)  # no state to wait on: the check is that no send follows
        self.assertEqual(clicks, [True], "the click found the text")
        self.assertEqual(self.sends.argv, [])
        self.assertEqual(voice.state["queued"], {})
        self.assertTrue(voice.state["last"]["cancelled"])

    def test_cancel_while_a_queued_text_is_being_held_back_drops_it(self):
        self.cancel_during_the_second_look(still_done=False)

    def test_cancel_just_before_a_queued_text_is_sent_drops_it(self):
        self.cancel_during_the_second_look(still_done=True)

    def test_a_queued_text_rechecks_done_before_its_send(self):
        # Queued behind a dialog; the dialog ends with the turn done, then the agent exits before the send: it
        # goes back in the queue, and goes once the agent there is idle again.
        d.config["voice_send_delay"] = 0
        self.sends.status["t1"] = "blocked"
        voice.heard("later", self.target)
        self.assertTrue(self.wait_for(lambda: voice.state["queued"].get("t1")))
        checks = []
        real = voice._still_done
        with mock.patch.object(voice, "_still_done", lambda t: checks.append(real(t)) or checks[-1]):
            self.sends.flip["t1"] = (self.sends.ls_reads + 1, {"status": "exited", "agent": ""})
            self.sends.status["t1"] = "done"
            self.assertTrue(self.wait_for(lambda: checks))
            time.sleep(0.3)
        self.assertEqual(checks[:1], [False], "the second read found it exited")
        self.assertEqual(self.sends.argv, [])
        self.assertTrue(voice.state["queued"].get("t1"), "still queued")
        self.sends.flip.clear()
        self.sends.status["t1"] = "idle"
        self.assertEqual(self.wait_send(), [["/bin/hc", "send", "t1", "[voice] later"]])

    def test_a_text_waits_at_most_the_cap_then_says_it_was_dropped(self):
        d.config["voice_send_delay"] = 0
        self.sends.status["t1"] = "blocked"
        with mock.patch.object(voice, "QUEUE_MAX_S", 0.3):
            voice.heard("too late", self.target)
            self.assertTrue(self.wait_for(lambda: (voice.state["last"] or {}).get("error")))
        self.assertEqual(self.sends.argv, [])
        self.assertEqual(voice.state["queued"], {})
        self.assertEqual((voice.state["last"]["ok"], voice.state["last"]["text"]), (False, "too late"))
        self.assertIn("still waiting on a dialog", voice.state["last"]["error"])

    def test_voice_json_is_written_for_the_mod(self):
        self.hold_window()
        voice.heard("hello", self.target)
        with open(os.path.join(d.HOME, "voice.json")) as f:
            got = json.load(f)
        self.assertEqual(got["pending"]["text"], "hello")
        self.assertEqual(got["pending"]["to"], "work / api")
        voice.cancel()


    def test_voice_json_never_goes_back_to_older_state(self):
        # Two threads publish: A took its snapshot first (nothing pending) but its write is slow, B took a newer one
        # (a text waiting) and writes first. A's late write must not put the older state back over it.
        self.hold_window()
        wrote, in_write, release = [], threading.Event(), threading.Event()
        real = voice.pl.write_json
        def slow_write(path, data, **kw):
            wrote.append(data["pending"] and data["pending"]["text"])
            if len(wrote) == 1:
                in_write.set()
                release.wait(5)
            return real(path, data, **kw)
        with mock.patch.object(voice.pl, "write_json", slow_write):
            a = threading.Thread(target=voice.publish)
            a.start()
            self.assertTrue(in_write.wait(5))
            voice.state["pending"] = {"id": 99, "text": "newer", "target": self.target, "until": time.time() + 60}
            b = threading.Thread(target=voice.publish)
            b.start()
            b.join(0.5)  # unserialized, B writes now; otherwise it waits for A
            release.set()
            a.join(5)
            b.join(5)
        with open(os.path.join(d.HOME, "voice.json")) as f:
            self.assertEqual(json.load(f)["pending"]["text"], "newer")
        voice.state["pending"] = None


class WakeTest(unittest.TestCase):
    """Only speech meant for herdr is sent: the wake word, a short window after it, or the listen key. A TV in the
    room is dropped unsent, and the [voice] prefix stays on what is sent."""

    hold_window = HeardTest.hold_window
    wait_send = HeardTest.wait_send
    fire = HeardTest.fire

    def setUp(self):
        HeardTest.setUp(self)
        d.config.update(voice_trigger="wake", voice_wake="herdr", voice_follow=8.0, voice="on", voice_paused=False)
        voice.sleep_now()
        self.addCleanup(voice.sleep_now)

    def heard_now(self, text):
        d.config["voice_send_delay"] = 0
        voice.heard(text, self.target)

    def test_off_by_default(self):
        self.assertEqual(d.DEFAULT_CONFIG["voice_trigger"], "always")
        self.assertEqual(d.DEFAULT_CONFIG["voice_wake"], "herdr")
        d.config.pop("voice_trigger", None)
        self.assertEqual(voice.trigger(), "always")

    def test_speech_without_the_wake_word_is_never_sent(self):
        for ad in ("Try the new whitening strips today", "and now back to the game", "call 1-800 now"):
            self.assertIsNone(voice.heard(ad, self.target))
        time.sleep(0.2)
        self.assertEqual(self.sends.argv, [])
        self.assertIsNone(voice.state["pending"])

    def test_the_wake_word_is_taken_off_and_the_rest_sent_with_the_prefix(self):
        self.heard_now("Herdr, run the tests.")
        self.assertEqual(self.wait_send()[0][-1], "[voice] run the tests.")

    def test_hey_and_whispers_spellings_wake_it(self):
        for said in ("Hey herder, check the logs", "OK, Herdr. check the logs", "her der check the logs",
                     "Herter: check the logs"):
            self.assertEqual(voice.strip_wake(said, "herdr"), (True, "check the logs"), said)

    def test_a_word_that_only_starts_like_it_doesnt(self):
        for said in ("Her doctor called", "heard you", "herd of cattle", "the herder said", "hey there"):
            self.assertFalse(voice.strip_wake(said, "herdr")[0], said)

    def test_a_wake_word_of_your_own(self):
        d.config["voice_wake"] = "computer"
        self.assertEqual(voice.strip_wake("Computer, open the PR"), (True, "open the PR"))
        self.assertFalse(voice.strip_wake("herdr open the PR")[0])

    def test_a_wake_word_of_more_than_three_words(self):
        d.config["voice_wake"] = "okay my trusty computer"
        self.assertEqual(voice.strip_wake("Okay, my trusty computer: open the PR"), (True, "open the PR"))
        self.assertFalse(voice.strip_wake("okay my trusty laptop open the PR")[0])
        d.config["voice_wake"] = "wake up you sleepy terminal"
        self.assertEqual(voice.strip_wake("wake up, you sleepy terminal run it"), (True, "run it"))

    def test_a_wake_word_that_starts_with_hey(self):
        d.config["voice_wake"] = "hey computer"
        self.assertEqual(voice.strip_wake("Hey computer, open the PR"), (True, "open the PR"))
        self.assertEqual(voice.strip_wake("OK hey computer open the PR"), (True, "open the PR"))
        self.assertFalse(voice.strip_wake("computer open the PR")[0])

    def test_thanks_or_bye_inside_the_window_is_sent(self):
        self.heard_now("herdr run the tests")
        for said in ("Thanks.", "bye"):
            self.heard_now(said)
        self.assertEqual([a[-1] for a in self.wait_send(3)],
                         ["[voice] run the tests", "[voice] Thanks.", "[voice] bye"])

    def test_whispers_made_up_lines_stay_dropped_inside_the_window(self):
        self.heard_now("herdr run the tests")
        for noise in ("Thanks for watching!", "Please subscribe.", "[Music]", "you", "You."):
            self.heard_now(noise)
        time.sleep(0.2)
        self.assertEqual([a[-1] for a in self.sends.argv], ["[voice] run the tests"])

    def test_thanks_with_the_window_closed_is_noise(self):
        self.heard_now("Thank you.")
        time.sleep(0.2)
        self.assertEqual(self.sends.argv, [])
        self.assertEqual(voice.awake(), 0)

    def tv_starts_talking(self, uid):
        with mock.patch.object(voice, "gather", lambda: (view(), doc(), TERMS)):
            voice.on_event({"event": "speech", "id": uid})

    def test_a_tv_on_the_focused_tab_cant_hold_a_send_back(self):
        # Sent in the window, then the window closes; a TV starts talking on the same tab before the send is due.
        self.hold_window()
        d.config["voice_follow"] = 0.2
        voice.heard("herdr run the tests", self.target)
        time.sleep(0.3)
        self.assertEqual(voice.awake(), 0)
        self.tv_starts_talking(41)
        self.fire()
        self.assertEqual(self.wait_send(), [["/bin/hc", "send", "t1", "[voice] run the tests"]])
        voice.on_event({"event": "text", "id": 41, "text": "and now back to the game"})
        time.sleep(0.2)
        self.assertEqual(len(self.sends.argv), 1, "the TV's line itself is dropped")

    def test_inside_the_window_it_still_waits_for_the_rest_of_the_sentence(self):
        self.hold_window()
        voice.heard("herdr that's gonna cancel", self.target)
        self.tv_starts_talking(42)
        self.fire()
        self.assertEqual(self.sends.argv, [], "held while the next piece isn't text yet")
        voice.on_event({"event": "text", "id": 42, "text": "the ongoing thing."})
        self.fire()
        self.assertEqual(self.wait_send(), [["/bin/hc", "send", "t1", "[voice] that's gonna cancel the ongoing thing."]])

    def test_a_held_send_goes_after_the_longest_hold(self):
        self.hold_window()
        voice.heard("herdr run the tests", self.target)
        self.tv_starts_talking(43)
        with mock.patch.object(voice, "HOLD_MAX_S", 0.3):
            self.fire()
            self.assertEqual(self.sends.argv, [])
            self.assertEqual(self.wait_send(), [["/bin/hc", "send", "t1", "[voice] run the tests"]])

    def test_more_speech_soon_after_goes_without_it(self):
        self.heard_now("herdr run the tests")
        self.heard_now("and then the linter")
        self.assertEqual([a[-1] for a in self.wait_send(2)], ["[voice] run the tests", "[voice] and then the linter"])

    def test_the_window_closes(self):
        d.config["voice_follow"] = 0.2
        self.heard_now("herdr run the tests")
        self.wait_send()
        time.sleep(0.3)
        self.heard_now("the weather tonight is clear")
        time.sleep(0.2)
        self.assertEqual(len(self.sends.argv), 1)

    def test_a_tv_left_talking_cant_hold_the_window_open(self):
        now = 1000.0
        voice.wake(now)
        for t in range(1, 200):
            voice.wake(now + t, follow=True)  # a follow-up every second
        self.assertLessEqual(voice._awake["until"], now + voice.AWAKE_MAX_S)

    def test_the_wake_word_alone_opens_the_window_and_sends_nothing(self):
        self.heard_now("Hey herdr.")
        time.sleep(0.1)
        self.assertEqual(self.sends.argv, [])
        self.assertGreater(voice.awake(), 0)
        self.heard_now("open the pull request")
        self.assertEqual(self.wait_send()[0][-1], "[voice] open the pull request")

    def test_the_listen_key_opens_the_window(self):
        code, out = voice.route(["listen"], "POST", {}, False)
        self.assertEqual(code, 200)
        self.assertTrue(out["listening"])
        self.assertTrue(out["awake_until"])
        self.heard_now("show me the diff")
        self.assertEqual(self.wait_send()[0][-1], "[voice] show me the diff")

    def test_the_listen_key_does_nothing_while_paused(self):
        d.config["voice_paused"] = True
        self.assertFalse(voice.listen())
        self.assertEqual(voice.awake(), 0)

    def test_pausing_closes_the_window(self):
        voice.wake()
        with mock.patch.object(voice, "applied", lambda: None):
            voice.route(["pause"], "POST", {"paused": True}, False)
        self.assertEqual(voice.awake(), 0)

    def test_saying_cancel_after_the_wake_word_cancels(self):
        self.hold_window()
        voice.heard("herdr delete the branch", self.target)
        voice.heard("herdr, cancel", self.target)
        self.assertIsNone(voice.state["pending"])
        self.assertTrue(voice.state["last"]["cancelled"])

    def test_whispers_lines_for_noise_are_never_sent(self):
        d.config["voice_trigger"] = "always"
        for noise in ("Thank you.", "Thanks for watching!", "you", "[Music]", "Please subscribe."):
            self.heard_now(noise)
        time.sleep(0.2)
        self.assertEqual(self.sends.argv, [])

    def test_with_the_switch_off_its_todays_behaviour_plus_the_noise_filter(self):
        p = mock.patch.object(voice, "applied", lambda: None)  # no helper start from the settings route
        p.start()
        self.addCleanup(p.stop)
        code, _ = voice.route(["settings"], "POST", {"voice_trigger": "always"}, True)
        self.assertEqual(code, 200)
        self.assertEqual(voice.trigger(), "always")
        self.heard_now("Thanks for watching!")
        self.heard_now("and now back to the game")  # no wake word, no window: sent, as before
        self.assertEqual([a[-1] for a in self.wait_send()], ["[voice] and now back to the game"])
        voice.route(["settings"], "POST", {"voice_trigger": "wake"}, True)
        self.assertEqual(voice.trigger(), "wake")

    def test_always_sends_everything_heard(self):
        d.config["voice_trigger"] = "always"
        self.heard_now("run the tests")
        self.assertEqual(self.wait_send()[0][-1], "[voice] run the tests")

    def test_the_mod_sees_the_trigger_and_the_window(self):
        snap = voice.snapshot()
        self.assertEqual((snap["trigger"], snap["wake"], snap["awake_until"]), ("wake", "herdr", None))
        voice.wake()
        self.assertGreater(voice.snapshot()["awake_until"], time.time())

    def test_the_settings_take_the_trigger(self):
        f = voice.SETTINGS
        self.assertEqual(f["voice_trigger"]("always"), "always")
        self.assertEqual(f["voice_trigger"]("anything"), "always")
        self.assertEqual(f["voice_wake"]("  Hey   Computer "), "hey computer")
        self.assertEqual(f["voice_wake"](""), "herdr")
        self.assertEqual(f["voice_follow"](120), 60.0)


class IdlePauseTest(unittest.TestCase):
    """Voice pauses itself after voice_idle seconds with nothing sent; dropped speech isn't use, waiting sends are."""

    def setUp(self):
        HeardTest.setUp(self)
        d.config.update(voice="on", voice_paused=False, voice_idle=120.0)
        voice.used(1000.0)
        self.addCleanup(voice.used)  # never leave the clock in 1970 for the supervisor tests

    def test_due_only_after_the_idle_time(self):
        self.assertFalse(voice.idle_due(1119.0))
        self.assertTrue(voice.idle_due(1120.0))

    def test_zero_never_pauses(self):
        d.config["voice_idle"] = 0
        self.assertFalse(voice.idle_due(99999.0))

    def test_a_send_counts_as_use(self):
        d.config["voice_send_delay"] = 0
        with mock.patch.object(voice.time, "time", lambda: 1100.0), mock.patch.object(voice, "in_background", lambda *a: None):
            voice.heard("run the tests", self.target)
        self.assertFalse(voice.idle_due(1200.0))
        self.assertTrue(voice.idle_due(1220.0))

    def test_dropped_speech_is_not_use(self):
        d.config["voice_trigger"] = "wake"
        voice.sleep_now()
        self.addCleanup(voice.sleep_now)
        with mock.patch.object(voice.time, "time", lambda: 1100.0):
            voice.heard("and now back to the game", self.target)
        self.assertTrue(voice.idle_due(1120.0))

    def test_hearing_or_a_waiting_send_holds_it_open(self):
        voice.state["hearing"] = True
        self.addCleanup(voice.state.update, hearing=False)
        self.assertFalse(voice.idle_due(5000.0))
        voice.state["hearing"] = False
        self.assertFalse(voice.idle_due(5100.0))  # counted from the last time it was busy
        self.assertTrue(voice.idle_due(5120.0))

    def test_pause_idle_pauses_the_mic(self):
        voice.pause_idle()
        self.assertTrue(d.config["voice_paused"])
        self.assertFalse(voice.wanted())

    def test_the_setting_is_bounded(self):
        self.assertEqual(voice.SETTINGS["voice_idle"]("9999"), 3600.0)
        self.assertEqual(voice.SETTINGS["voice_idle"](-5), 0.0)
        self.assertEqual(voice.SETTINGS["voice_trigger"]("anything"), "always")
        self.assertEqual(voice.SETTINGS["voice_trigger"]("wake"), "wake")


class SupervisorTest(unittest.TestCase):
    """The helper is started when Voice is on, started again with a growing wait when it dies, stopped when off."""

    def setUp(self):
        scratch_home()
        kept = copy.deepcopy(d.config)
        self.addCleanup(lambda: (d.config.clear(), d.config.update(kept)))
        self.addCleanup(voice.stop_helper)
        self.dir = tempfile.mkdtemp()
        self.script = os.path.join(self.dir, "fake_helper.py")
        with open(self.script, "w") as f:
            f.write("import json,sys,time\nprint(json.dumps({'event':'ready'}),flush=True)\n"
                    "sys.exit(0) if 'die' in open(sys.argv[0]+'.mode').read() else sys.stdin.read()\n")
        self.mode("live")
        os.makedirs(voice.home(), exist_ok=True)
        for p in (mock.patch.object(voice, "is_installed", lambda: True),
                  mock.patch.object(voice, "helper_path", lambda: self.script),
                  mock.patch.object(voice._helper(), "venv_python", lambda home: sys.executable)):
            p.start()
            self.addCleanup(p.stop)
        voice._fails[0], voice._next_start[0] = 0, 0.0

    def mode(self, m):
        with open(self.script + ".mode", "w") as f:
            f.write(m)

    def until(self, cond, timeout=5):
        end = time.time() + timeout
        while not cond() and time.time() < end:
            time.sleep(0.05)
        return cond()

    def test_off_by_default_and_nothing_runs(self):
        self.assertFalse(d.DEFAULT_CONFIG["voice"])
        d.config["voice"] = False
        voice.tick()
        self.assertIsNone(voice._proc[0])

    def test_on_starts_it_and_off_stops_it(self):
        d.config.update(voice=True, voice_paused=False)
        voice.tick()
        self.assertTrue(self.until(lambda: voice.state["helper"] == "running"))
        proc = voice._proc[0]
        d.config["voice_paused"] = True
        voice.tick()
        self.assertIsNone(voice._proc[0])
        self.assertIsNotNone(proc.poll(), "the helper ended when its stdin closed")

    def test_callers_at_once_start_exactly_one_helper(self):
        # The supervisor, a settings save and the end of an install can all tick at the same moment.
        d.config.update(voice=True, voice_paused=False)
        real, started = subprocess.Popen, []

        def popen(argv, *a, **kw):
            if "listen" not in argv:  # ps, from the check for a helper left running
                return real(argv, *a, **kw)
            time.sleep(0.05)  # widen the window two unlocked callers would both fall into
            p = real(argv, *a, **kw)
            started.append(p)
            return p
        go = threading.Barrier(8)

        def call():
            go.wait()
            voice.tick()
        with mock.patch.object(voice.subprocess, "Popen", popen):
            threads = [threading.Thread(target=call) for _ in range(8)]
            for t in threads:
                t.start()
            for t in threads:
                t.join()
        self.assertEqual(len(started), 1)
        self.assertTrue(self.until(lambda: voice.state["helper"] == "running"))
        d.config["voice"] = False
        voice.tick()
        self.assertIsNotNone(started[0].poll(), "off ends it: the microphone closes")

    def test_a_helper_left_running_is_ended(self):
        # A daemon that died (or a start that lost track of its helper) left one listening: the next start ends it
        # and its process group, before starting its own.
        d.config.update(voice=True, voice_paused=False)
        voice.tick()
        self.assertTrue(self.until(lambda: voice.state["helper"] == "running"))
        orphan = voice._proc[0]
        voice._proc[0] = None  # forgotten, as a daemon restart forgets it
        with open(voice.pidfile()) as f:
            self.assertEqual(int(f.read()), orphan.pid)
        self.assertTrue(voice.kill_orphan())
        self.assertTrue(self.until(lambda: orphan.poll() is not None))
        self.assertFalse(os.path.exists(voice.pidfile()))

    def test_voice_off_ends_a_helper_left_running(self):
        d.config.update(voice=True, voice_paused=False)
        voice.tick()
        self.assertTrue(self.until(lambda: voice.state["helper"] == "running"))
        orphan = voice._proc[0]
        voice._proc[0] = None
        d.config["voice"] = False
        voice.tick()
        self.assertTrue(self.until(lambda: orphan.poll() is not None), "the mic closes when Voice goes off")

    def test_a_stale_pidfile_ends_nothing_else(self):
        # The pid in helper.pid now belongs to some other process: it is left alone.
        other = subprocess.Popen([sys.executable, "-c", "import time; time.sleep(30)"])
        self.addCleanup(other.kill)
        with open(voice.pidfile(), "w") as f:
            f.write(str(other.pid))
        self.assertFalse(voice.kill_orphan())
        self.assertIsNone(other.poll())

    def test_a_replaced_helpers_events_are_not_handled(self):
        # Each event is handled once, from the current helper only.
        seen = []
        proc = mock.Mock()
        proc.stdout = io.StringIO('{"event": "speech", "id": 1}\n{"event": "text", "id": 1, "text": "hi"}\n')
        with mock.patch.object(voice, "on_event", seen.append):
            voice._proc[0] = None
            voice._read(proc)
            self.assertEqual(seen, [])
            proc.stdout = io.StringIO('{"event": "speech", "id": 1}\n')
            voice._proc[0] = proc
            voice._read(proc)
            voice._proc[0] = None
        self.assertEqual(seen, [{"event": "speech", "id": 1}])

    def test_a_second_helper_for_the_same_home_exits(self):
        if os.name == "nt":
            self.skipTest("the helper lock is fcntl's")
        tmp = tempfile.mkdtemp()
        held = helper.only_helper(tmp)
        self.assertTrue(held)
        evs = events(lambda: self.assertEqual(helper.cmd_listen(mock.Mock(home=tmp)), 5))
        self.assertEqual(evs[0]["event"], "error")
        held.close()

    def test_a_helper_that_dies_is_started_again_after_a_wait(self):
        self.mode("die")
        d.config.update(voice=True, voice_paused=False)
        voice.tick()
        first = voice._proc[0]
        first.wait(5)
        # Its "ready" is read on another thread: wait for it, or it can land after the restart below and say running.
        self.assertTrue(self.until(lambda: voice.state["helper"] == "running"))
        voice.tick()
        self.assertEqual(voice.state["helper"], "restarting")
        self.assertGreater(voice._next_start[0], time.time())
        self.mode("live")
        voice._next_start[0] = 0
        voice.tick()
        self.assertIsNot(voice._proc[0], first)
        self.assertTrue(self.until(lambda: voice.state["helper"] == "running"))


class InputDeviceTest(unittest.TestCase):
    """The helper's input: which one the daemon asks for, what it says about it, and starting again on a new one."""

    def setUp(self):
        kept = copy.deepcopy(d.config)
        self.addCleanup(lambda: (d.config.clear(), d.config.update(kept)))
        kept_state = copy.deepcopy(voice.state)
        self.addCleanup(lambda: (voice.state.clear(), voice.state.update(kept_state)))

    def test_ready_names_the_device_and_the_log_says_so(self):
        logged = []
        with mock.patch.object(d, "log", lambda *a: logged.append(" ".join(str(x) for x in a))):
            voice.on_event({"event": "ready", "device": "USB Audio"})
        self.assertEqual((voice.state["helper"], voice.state["device"]), ("running", "USB Audio"))
        self.assertIn("voice listening on USB Audio", logged)
        self.assertEqual(voice.snapshot()["device"], "USB Audio")

    def test_a_silence_warning_is_kept_until_sound_comes_back(self):
        voice.on_event({"event": "ready", "device": "Pods"})
        voice.on_event({"event": "warning", "device": "Pods", "warning": "your mic (Pods) is sending silence", "silent": True})
        snap = voice.snapshot()
        self.assertEqual((snap["warning"], snap["device"], snap["helper"]), ("your mic (Pods) is sending silence", "Pods", "running"))
        with open(os.path.join(d.HOME, "voice.json")) as f:
            self.assertIn("sending silence", json.load(f)["warning"], "the mod reads it from voice.json")
        voice.on_event({"event": "ready", "device": "Pods"})
        self.assertEqual(voice.snapshot()["warning"], "")

    def test_the_status_names_the_whisper_cli_fallback_in_use(self):
        logged = []
        with mock.patch.object(d, "log", lambda *a: logged.append(" ".join(str(x) for x in a))):
            voice.on_event({"event": "engine", "whisper_cli": "/opt/homebrew/bin/whisper-cli"})
        self.assertEqual(voice.snapshot()["whisper_cli"], "/opt/homebrew/bin/whisper-cli")
        self.assertEqual(voice.route([], "GET", {}, False)[1]["whisper_cli"], "/opt/homebrew/bin/whisper-cli")
        with open(os.path.join(d.HOME, "voice.json")) as f:
            self.assertEqual(json.load(f)["whisper_cli"], "/opt/homebrew/bin/whisper-cli")
        self.assertTrue(any("/opt/homebrew/bin/whisper-cli" in ln for ln in logged), logged)
        voice.on_event({"event": "engine", "whisper_cli": ""})
        self.assertEqual(voice.snapshot()["whisper_cli"], "", "in process: no path")

    def test_the_inputs_listed_are_kept_for_the_web_ui(self):
        voice.on_event({"event": "devices", "devices": ["USB Audio", "Webcam", 3], "default": "Webcam"})
        with mock.patch.object(voice, "is_installed", lambda: False):
            got = voice.route(["devices"], "GET", {}, True)
        self.assertEqual(got, (200, {"devices": ["USB Audio", "Webcam"], "default": "Webcam", "input": "", "device": voice.state["device"]}))

    def test_the_helper_is_asked_for_the_chosen_input_and_started_again_on_a_change(self):
        scratch_home()
        self.addCleanup(voice.stop_helper)
        tmp = tempfile.mkdtemp()
        script = os.path.join(tmp, "fake_helper.py")
        with open(script, "w") as f:
            f.write("import json,sys\nprint(json.dumps({'event':'ready','device':sys.argv[-1]}),flush=True)\nsys.stdin.read()\n")
        os.makedirs(voice.home(), exist_ok=True)
        argvs = []
        real = subprocess.Popen

        def popen(argv, *a, **kw):
            if "listen" in argv:
                argvs.append(list(argv))
            return real(argv, *a, **kw)
        with mock.patch.object(voice, "is_installed", lambda: True), \
                mock.patch.object(voice, "helper_path", lambda: script), \
                mock.patch.object(voice._helper(), "venv_python", lambda home: sys.executable), \
                mock.patch.object(voice.subprocess, "Popen", popen):
            voice._fails[0], voice._next_start[0] = 0, 0.0
            d.config.update(voice=True, voice_paused=False, voice_input="")
            voice.tick()
            first = voice._proc[0]
            self.assertNotIn("--device", argvs[0], "the system default: no --device")
            d.config["voice_input"] = "USB Audio"
            voice.tick()
            self.assertIsNotNone(first.poll(), "the old helper ended: one microphone at a time")
            self.assertEqual(argvs[-1][-2:], ["--device", "USB Audio"])
            end = time.time() + 5
            while voice.state["device"] != "USB Audio" and time.time() < end:
                time.sleep(0.05)
            self.assertEqual(voice.state["device"], "USB Audio")
            voice.tick()
            self.assertEqual(len(argvs), 2, "the same input: left running")



    def test_the_pause_reaches_the_helper_and_a_change_restarts_it(self):
        scratch_home()
        self.addCleanup(voice.stop_helper)
        tmp = tempfile.mkdtemp()
        script = os.path.join(tmp, "fake_helper.py")
        with open(script, "w") as f:
            f.write("import json,sys\nprint(json.dumps({'event':'ready'}),flush=True)\nsys.stdin.read()\n")
        os.makedirs(voice.home(), exist_ok=True)
        argvs = []
        real = subprocess.Popen

        def popen(argv, *a, **kw):
            if "listen" in argv:
                argvs.append(list(argv))
            return real(argv, *a, **kw)
        with mock.patch.object(voice, "is_installed", lambda: True), \
                mock.patch.object(voice, "helper_path", lambda: script), \
                mock.patch.object(voice._helper(), "venv_python", lambda home: sys.executable), \
                mock.patch.object(voice.subprocess, "Popen", popen):
            voice._fails[0], voice._next_start[0] = 0, 0.0
            d.config.update(voice=True, voice_paused=False, voice_input="", voice_pause=1.2)
            voice.tick()
            self.assertEqual(argvs[0][argvs[0].index("--pause") + 1], "1.2")
            d.config["voice_pause"] = 2.0
            voice.tick()
            self.assertEqual(len(argvs), 2)
            self.assertEqual(argvs[1][argvs[1].index("--pause") + 1], "2")

    def test_the_helper_cuts_sentences_at_the_pause_its_given(self):
        seg = helper.Segmenter(silence_ms=1200)
        per = helper.CHUNK / helper.RATE * 1000
        pushes = [(b"x", 0.9)] * 20 + [(b"x", 0.0)] * int(1000 / per) + [(b"x", 0.9)] * 20 + [(b"x", 0.0)] * int(1300 / per)
        ends = [ev for c, p in pushes for ev in seg.push(c, p) if ev[0] == "end"]
        self.assertEqual(len(ends), 1, "a 1 s pause stays inside the sentence")
        self.assertEqual(helper.PAUSE_MS, 1200)



class FakeStream:
    def __init__(self, sd, kw):
        self.sd, self.kw = sd, kw
        self.callback = kw["callback"]
        idx = kw.get("device")
        self.name = sd.inputs[idx] if idx is not None else sd.default
        self.open = False

    def start(self):
        self.open = True

    def stop(self):
        self.open = False

    def close(self):
        self.open = False


class FakeSD:
    """sounddevice as the helper uses it: inputs by index, a default, streams fed by the test. No audio hardware."""

    def __init__(self, inputs, default):
        self.inputs, self.default = list(inputs), default
        self.streams, self.restarts, self.fail = [], 0, 0

    def query_devices(self, kind=None):
        if kind == "input":
            if self.default is None:
                raise RuntimeError("no default input")
            return {"name": self.default, "max_input_channels": 1}
        return [{"name": n, "max_input_channels": 1} for n in self.inputs] + [{"name": "Speakers", "max_input_channels": 0}]

    def _terminate(self):
        self.restarts += 1

    def _initialize(self):
        pass

    def InputStream(self, **kw):
        if self.fail:
            self.fail -= 1
            raise RuntimeError("Error opening InputStream: Internal PortAudio error")
        st = FakeStream(self, kw)
        self.streams.append(st)
        return st


class MicTest(unittest.TestCase):
    """The helper's microphone with a fake sounddevice and clock: silence is noticed and named, the stream is opened
    again (PortAudio restarted) on silence or a new default input, with a growing wait. No real microphone."""

    def drive(self, sd, signal, until, device="", default_input=lambda: None):
        """Run a Mic until until(t, mic) is true; every poll feeds the open stream signal(stream name, t)."""
        t = [0.0]
        stop = threading.Event()
        mic = None

        def wait(_stop, s):
            t[0] += s
            live = [st for st in sd.streams if st.open]
            if live:
                live[-1].callback([signal(live[-1].name, t[0])], 1, None, None)
            if until(t[0], mic) or t[0] > 600:
                stop.set()
            return stop.is_set()
        mic = helper.Mic(sd, device, peak=lambda x: max(abs(v) for v in x), default_input=default_input,
                         clock=lambda: t[0], wait=wait)
        out = io.StringIO()
        with redirect_stdout(out), mock.patch.object(helper.sys, "stderr", io.StringIO()) as err:
            code = mic.run(stop)
        evs = [json.loads(line) for line in out.getvalue().splitlines() if line.strip()]
        return code, evs, err.getvalue(), t[0]

    def test_zeros_then_audio_warns_with_the_device_reopens_and_recovers(self):
        sd = FakeSD(["Pods", "USB Audio"], "Pods")
        # The Pods go silent (switched to a phone) for 20 s, then come back.
        code, evs, log, _ = self.drive(sd, lambda name, t: 0.0 if t < 20 else 0.2,
                                       until=lambda t, mic: t >= 25)
        kinds = [e["event"] for e in evs]
        self.assertEqual(kinds, ["ready", "warning", "ready"], evs)
        self.assertEqual(evs[0]["device"], "Pods")
        self.assertIn("your mic (Pods) is sending silence", evs[1]["warning"])
        self.assertTrue(evs[1]["silent"])
        self.assertGreater(len(sd.streams), 1, "opened again on silence")
        self.assertGreater(sd.restarts, 0, "PortAudio restarted, so it sees the devices as they are now")
        self.assertIn("opened 'Pods'", log)
        self.assertIn("reopening: silence", log)
        self.assertEqual(code, 0)

    def test_reopens_on_silence_wait_longer_each_time(self):
        sd = FakeSD(["Pods"], "Pods")
        opened_at = []
        real_open = helper.Mic.open

        def spy(mic):
            opened_at.append(mic.clock())
            return real_open(mic)
        with mock.patch.object(helper.Mic, "open", spy):
            self.drive(sd, lambda name, t: 0.0, until=lambda t, mic: t >= 120)
        gaps = [b - a for a, b in zip(opened_at, opened_at[1:])]
        self.assertGreaterEqual(len(gaps), 3)
        self.assertTrue(all(b >= a for a, b in zip(gaps, gaps[1:])) and gaps[0] < gaps[-1], gaps)
        self.assertLessEqual(max(gaps), helper.SILENCE_S + helper.REOPEN_MAX_S + 1)

    def test_sound_never_warns(self):
        sd = FakeSD(["USB Audio"], "USB Audio")
        _, evs, _, _ = self.drive(sd, lambda name, t: 0.01, until=lambda t, mic: t >= 30)
        self.assertEqual([e["event"] for e in evs], ["ready"])
        self.assertEqual(len(sd.streams), 1)

    def test_a_new_default_input_is_followed(self):
        sd = FakeSD(["Pods", "Webcam"], "Pods")
        default = {"name": "Pods"}

        def until(t, mic):
            if t >= 5 and default["name"] == "Pods":
                sd.default = default["name"] = "Webcam"  # macOS switched its input
            return t >= 10
        _, evs, log, _ = self.drive(sd, lambda name, t: 0.1, until, default_input=lambda: default["name"])
        self.assertEqual([(e["event"], e.get("device")) for e in evs], [("ready", "Pods"), ("ready", "Webcam")])
        self.assertIn("the default input changed from 'Pods' to 'Webcam'", log)
        self.assertEqual(sd.restarts, 1)

    def test_a_chosen_input_is_opened_by_its_index_and_never_follows_the_default(self):
        sd = FakeSD(["Pods", "USB Audio"], "Pods")
        _, evs, _, _ = self.drive(sd, lambda name, t: 0.1, until=lambda t, mic: t >= 10, device="USB Audio",
                                  default_input=lambda: "Webcam")
        self.assertEqual(sd.streams[0].kw["device"], 1)
        self.assertEqual([(e["event"], e.get("device")) for e in evs], [("ready", "USB Audio")])

    def test_a_chosen_input_that_isnt_there_falls_back_and_says_so(self):
        sd = FakeSD(["Webcam"], "Webcam")
        _, evs, _, _ = self.drive(sd, lambda name, t: 0.1, until=lambda t, mic: t >= 2, device="USB Audio")
        self.assertEqual([e["event"] for e in evs], ["ready", "warning"])
        self.assertEqual(evs[0]["device"], "Webcam")
        self.assertIn("USB Audio isn't connected; using Webcam", evs[1]["warning"])

    def test_the_isnt_connected_warning_is_said_once_per_reopen_streak(self):
        # The chosen input is gone and the fallback is silent: it reopens again and again, but says it once.
        sd = FakeSD(["Webcam"], "Webcam")
        _, evs, log, _ = self.drive(sd, lambda name, t: 0.0, until=lambda t, mic: t >= 120, device="USB Audio")
        self.assertGreater(len(sd.streams), 2, "it reopened several times")
        said = [e for e in evs if "isn't connected" in (e.get("warning") or "")]
        self.assertEqual(len(said), 1)

    def test_an_input_that_wont_open_is_tried_again_with_a_wait(self):
        sd = FakeSD(["Pods"], "Pods")
        sd.fail = 2
        _, evs, log, _ = self.drive(sd, lambda name, t: 0.1, until=lambda t, mic: t >= 20)
        self.assertEqual([e["event"] for e in evs], ["error", "error", "ready"])
        self.assertIn("couldn't open the microphone (system default)", evs[0]["error"])
        self.assertEqual(len(sd.streams), 1)

    def test_the_devices_command_lists_inputs_only(self):
        sd = FakeSD(["Pods", "USB Audio"], "Pods")
        with mock.patch.dict(sys.modules, {"sounddevice": sd}):
            evs = events(lambda: helper.cmd_devices(mock.Mock(home="")))
        self.assertEqual(evs, [{"event": "devices", "devices": ["Pods", "USB Audio"], "default": "Pods"}])
        self.assertEqual(sd.streams, [], "listing opens no stream")






# -- The helper --------------------------------------------------------------------------------------------------

def speech_pcm():
    return helper.read_wav(SPEECH)


def events(fn):
    out = io.StringIO()
    with redirect_stdout(out):
        fn()
    return [json.loads(line) for line in out.getvalue().splitlines() if line.strip()]


class SegmenterTest(unittest.TestCase):
    def run_energy(self, pcm):
        chunks = helper.split_chunks(pcm)
        probs = [helper.energy_prob(array.array("h", c)) for c in chunks]
        got = []
        return events(lambda: helper.run_events(chunks, probs, helper.Segmenter(), lambda ch, uid: got.append(ch))), got

    def test_two_utterances_with_a_pause_between(self):
        pcm = speech_pcm()
        silence = b"\0\0" * int(helper.RATE * 1.5)
        evs, got = self.run_energy(silence + pcm + silence + pcm + silence)
        self.assertEqual([(e["event"], e["id"]) for e in evs], [("speech", 1), ("speech", 2)])
        self.assertEqual(len(got), 2)
        for chunks in got:
            ms = len(chunks) * helper.CHUNK / helper.RATE * 1000
            self.assertTrue(4000 < ms < 6500, ms)

    def test_silence_alone_is_no_utterance(self):
        evs, got = self.run_energy(b"\0\0" * helper.RATE * 3)
        self.assertEqual((evs, got), ([], []))

    def test_a_click_is_no_utterance(self):
        seg = helper.Segmenter()
        out = [seg.push(b"x", 0.9)] + [seg.push(b".", 0.0) for _ in range(40)]
        self.assertEqual([e for evs in out for e in evs], [])

    def test_a_long_utterance_is_cut(self):
        seg = helper.Segmenter(max_ms=1000)
        ends = [e for _ in range(100) for e in seg.push(b"x", 0.9) if e[0] == "end"]
        self.assertGreaterEqual(len(ends), 2)

    @unittest.skipIf(os.name == "nt", "the stand-in whisper-cli is a shell script")
    def test_text_comes_from_whisper_cli(self):
        fake = os.path.join(tempfile.mkdtemp(), "whisper-cli")
        with open(fake, "w") as f:
            f.write("#!/bin/sh\n# checks it was given a WAV, then says what it heard\n"
                    "for a; do case $a in *.wav) test -s \"$a\" || exit 3;; esac; done\n"
                    "echo ' and so my fellow Americans.'\n")
        os.chmod(fake, os.stat(fake).st_mode | stat.S_IEXEC)
        chunks = helper.split_chunks(speech_pcm())
        probs = [helper.energy_prob(array.array("h", c)) for c in chunks]
        evs = events(lambda: helper.run_events(chunks, probs, helper.Segmenter(), helper.finish_utterance("m.bin", fake)))
        self.assertEqual(evs, [{"event": "speech", "id": 1}, {"event": "text", "id": 1, "text": "and so my fellow Americans."}])
        leftovers = [n for n in os.listdir(tempfile.gettempdir()) if n.startswith("peerlink-dictate-")]
        self.assertEqual(leftovers, [], "the temporary WAV is removed")

    def test_whisper_noise_markers_are_dropped(self):
        self.assertEqual(helper.clean_text(" [BLANK_AUDIO]\n"), "")
        self.assertEqual(helper.clean_text("eeeeeeeeeeeeee"), "")
        self.assertEqual(helper.clean_text(" Ask not\n what your country "), "Ask not what your country")

    def test_the_file_command_gives_the_daemons_events(self):
        tmp = tempfile.mkdtemp()
        path = os.path.join(tmp, "two.wav")
        silence = b"\0\0" * helper.RATE
        with wave.open(path, "wb") as w:
            w.setnchannels(1)
            w.setsampwidth(2)
            w.setframerate(helper.RATE)
            w.writeframes(silence + speech_pcm() + silence)
        evs = events(lambda: helper.main(["file", path, "--home", tmp, "--energy", "--no-text"]))
        self.assertEqual([e["event"] for e in evs], ["speech", "utterance"])

    def test_the_helper_venv_uses_a_python_its_packages_support(self):
        # The daemon's own Python may be newer than onnxruntime's wheels: the newest supported one found is used.
        vers = {"/py/new": (3, 15), "/py/twelve": (3, 12), "/py/nine": (3, 9)}
        with mock.patch.object(helper.sys, "executable", "/py/new"), \
                mock.patch.object(helper.shutil, "which", lambda c: {"python3.12": "/py/twelve", "python3": "/py/nine"}.get(c)), \
                mock.patch.object(helper, "py_version", lambda p: vers.get(p)):
            self.assertEqual(helper.pick_python(), "/py/twelve")
            self.assertEqual(helper.pick_python("/given"), "/given")
        with mock.patch.object(helper.sys, "executable", "/py/new"), mock.patch.object(helper.shutil, "which", lambda c: None), \
                mock.patch.object(helper, "py_version", lambda p: vers.get(p)), mock.patch.object(helper.os, "access", lambda *a: False):
            self.assertEqual(helper.pick_python(), "")

    def test_not_installed_until_its_mark_and_venv_are_there(self):
        tmp = tempfile.mkdtemp()
        self.assertFalse(helper.installed(tmp))


class PinnedTest(unittest.TestCase):
    """The models come from a fixed commit and are checked; pip installs exact versions with every file's hash."""

    def test_models_are_pinned_to_a_commit_with_a_checksum(self):
        import re
        for url, sha in ((helper.SILERO_URL, helper.SILERO_SHA256), (helper.WHISPER_URL, helper.WHISPER_SHA256)):
            self.assertRegex(url, r"/[0-9a-f]{40}/", "a commit, not a branch")
            self.assertNotRegex(url, r"/(master|main)/")
            self.assertTrue(re.fullmatch(r"[0-9a-f]{64}", sha))

    def serve(self, body):
        import pathlib
        path = os.path.join(tempfile.mkdtemp(), "m.bin")
        with open(path, "wb") as f:
            f.write(body)
        return pathlib.Path(path).as_uri()

    def test_a_download_that_doesnt_match_is_never_put_in_place(self):
        import hashlib
        dest = os.path.join(tempfile.mkdtemp(), "model.bin")
        url = self.serve(b"not the model")
        with self.assertRaises(ValueError):
            helper.fetch(url, dest, "0" * 64)
        self.assertEqual(os.listdir(os.path.dirname(dest)), [], "neither the model nor its .part")
        helper.fetch(url, dest, hashlib.sha256(b"not the model").hexdigest())
        self.assertTrue(helper.model_ok(dest, hashlib.sha256(b"not the model").hexdigest()))
        self.assertFalse(helper.model_ok(dest, "0" * 64), "a changed file is fetched again")

    def test_every_package_is_pinned_with_hashes(self):
        with open(helper.REQUIREMENTS) as f:
            text = f.read()
        reqs = [ln for ln in text.splitlines() if ln and not ln.startswith((" ", "#"))]
        self.assertTrue(reqs)
        names = set()
        for ln in reqs:
            self.assertRegex(ln, r"^[A-Za-z0-9_.-]+==[0-9][^ ;]* ?(;.*)?\\$", "an exact version, then its hashes")
            names.add(ln.split("==")[0].lower())
        self.assertTrue({"numpy", "onnxruntime", "sounddevice"} <= names)
        self.assertNotIn("--hash=sha256:", text.replace("    --hash=sha256:", ""), "hashes only under a package")

    def test_pip_is_told_to_require_hashes(self):
        tmp = tempfile.mkdtemp()
        calls = []

        def run(argv, **kw):
            calls.append(argv)
            return subprocess.CompletedProcess(argv, 1, "", "stop here")
        with mock.patch.object(helper, "whisper_cli", lambda: "/bin/whisper-cli"), \
                mock.patch.object(helper, "py_version", lambda p: (3, 12)), \
                mock.patch.object(helper.os.path, "exists", lambda p: True), \
                mock.patch.object(helper, "run_step", lambda argv, step, limit: run(argv)):
            events(lambda: helper.cmd_install(mock.Mock(home=tmp, python="", model="base.en")))
        pip = next(c for c in calls if "pip" in c)
        self.assertIn("--require-hashes", pip)
        self.assertEqual(pip[pip.index("-r") + 1], helper.REQUIREMENTS)


def marker_true(marker, system, arch):
    """A requirement line's environment marker, for the platform markers the pins use (sys_platform, platform_machine)."""
    if not marker.strip():
        return True
    expr = marker.replace("sys_platform", repr(system)).replace("platform_machine", repr(arch))
    if "python" in expr:
        raise AssertionError("only platform markers expected here: " + marker)
    return eval(expr, {"__builtins__": {}})  # noqa: S307  (our own file's markers, platform names substituted)


class InstallPlanTest(unittest.TestCase):
    """What install puts where: pywhispercpp with a wheel for every OS, the Pythons it has wheels for, and no
    whisper-cli or Homebrew needed."""

    PLATFORMS = (("darwin", "arm64", "1.5.1"), ("darwin", "x86_64", "1.2.0"), ("linux", "x86_64", "1.5.1"),
                 ("linux", "aarch64", "1.5.1"), ("win32", "AMD64", "1.5.1"))

    def pins(self, name):
        with open(helper.REQUIREMENTS) as f:
            lines = [ln.rstrip().rstrip("\\").rstrip() for ln in f if ln.lower().startswith(name + "==")]
        return [(ln.split(";")[0].split("==")[1].strip(), ln.split(";", 1)[1] if ";" in ln else "") for ln in lines]

    def test_each_os_gets_exactly_one_pywhispercpp(self):
        pins = self.pins("pywhispercpp")
        self.assertTrue(pins)
        for system, arch, want in self.PLATFORMS:
            got = [ver for ver, marker in pins if marker_true(marker, system, arch)]
            self.assertEqual(got, [want], (system, arch))

    def test_an_intel_mac_gets_a_python_its_last_wheels_have(self):
        self.assertNotIn((3, 13), helper.supported("darwin", "x86_64"))
        self.assertIn((3, 12), helper.supported("darwin", "x86_64"))
        for system, arch in (("darwin", "arm64"), ("linux", "x86_64"), ("win32", "AMD64")):
            self.assertIn((3, 13), helper.supported(system, arch))
        vers = {"/py/13": (3, 13), "/py/12": (3, 12)}
        with mock.patch.object(helper, "supported", lambda *a: helper.SUPPORTED[1:]), \
                mock.patch.object(helper.sys, "executable", "/py/13"), \
                mock.patch.object(helper.shutil, "which", lambda c: {"python3.12": "/py/12"}.get(c)), \
                mock.patch.object(helper, "py_version", lambda p: vers.get(p)):
            self.assertEqual(helper.pick_python(), "/py/12")

    def test_install_needs_no_whisper_cli_and_fetches_the_chosen_model(self):
        tmp = tempfile.mkdtemp()
        calls, fetched = [], []

        def run(argv, **kw):
            calls.append(argv)
            return subprocess.CompletedProcess(argv, 0, "", "")
        with mock.patch.object(helper, "whisper_cli", lambda: ""), \
                mock.patch.object(helper, "py_version", lambda p: (3, 12)), \
                mock.patch.object(helper, "pick_python", lambda given="": "/py/12"), \
                mock.patch.object(helper, "venv_python", lambda home: os.path.join(home, "py")), \
                mock.patch.object(helper, "fetch", lambda url, dest, sha, progress=None, size=0: fetched.append((url, sha)) or open(dest, "w").close()), \
                mock.patch.object(helper, "run_step", lambda argv, step, limit: run(argv)):
            open(os.path.join(tmp, "py"), "w").close()
            evs = events(lambda: helper.main(["install", "--home", tmp, "--model", "small.en"]))
            self.assertTrue(helper.installed(tmp, "small.en"))
            self.assertFalse(helper.installed(tmp, "large-v3-turbo"), "a model that isn't here isn't installed")
        self.assertEqual(evs[-1], {"event": "installed"}, evs)
        self.assertNotIn("error", [e["event"] for e in evs])
        self.assertEqual([u.rsplit("/", 1)[1] for u, _ in fetched], ["silero_vad.onnx", "ggml-small.en.bin"])

    def test_models_are_pinned_and_the_hint_follows_the_machine(self):
        import re
        for name, m in helper.MODELS.items():
            self.assertRegex(m["url"], r"/resolve/[0-9a-f]{40}/ggml-", name)
            self.assertTrue(re.fullmatch(r"[0-9a-f]{64}", m["sha256"]), name)
        tmp = tempfile.mkdtemp()
        hints = {k: {c["name"]: c["hint"] for c in helper.model_choices(tmp, k)} for k in ("apple", "gpu", "cpu")}
        self.assertEqual(hints["apple"]["large-v3-turbo"], "")
        self.assertIn("needs Apple silicon or a GPU", hints["cpu"]["large-v3-turbo"])
        self.assertIn("CUDA", hints["gpu"]["large-v3-turbo"])
        self.assertEqual({hints[k]["base.en"] for k in hints}, {""})
        with mock.patch.object(helper.sys, "platform", "darwin"), mock.patch.object(helper.platform, "machine", lambda: "arm64"):
            self.assertEqual(helper.machine(), "apple")
        with mock.patch.object(helper.sys, "platform", "linux"), mock.patch.object(helper.platform, "machine", lambda: "x86_64"):
            with mock.patch.object(helper.shutil, "which", lambda c: "/usr/bin/nvidia-smi" if c == "nvidia-smi" else None):
                self.assertEqual(helper.machine(), "gpu")
            with mock.patch.object(helper.shutil, "which", lambda c: None):
                self.assertEqual(helper.machine(), "cpu")

    def test_whisper_cli_is_only_the_fallback(self):
        with mock.patch.object(helper, "Whisper", side_effect=ImportError("no pywhispercpp")), \
                mock.patch.object(helper, "whisper_cli", lambda: ""):
            with self.assertRaisesRegex(RuntimeError, "pywhispercpp"):
                helper.transcriber("m.bin")
        with mock.patch.object(helper, "Whisper", side_effect=ImportError("no pywhispercpp")), \
                mock.patch.object(helper, "whisper_cli", lambda: "/bin/whisper-cli"), \
                mock.patch.object(helper, "transcribe", lambda pcm, model, cli: f"{cli} {model}"), redirect_stdout(io.StringIO()):
            self.assertEqual(helper.transcriber("m.bin")(b""), "/bin/whisper-cli m.bin")
        with mock.patch.object(helper, "Whisper", lambda path: (lambda pcm: "in process")):
            self.assertEqual(helper.transcriber("m.bin")(b""), "in process")

    def test_the_whisper_cli_fallback_carries_its_path_for_the_status(self):
        with mock.patch.object(helper, "Whisper", side_effect=ImportError("no pywhispercpp")), \
                mock.patch.object(helper, "whisper_cli", lambda: "/usr/local/bin/whisper-cli"), redirect_stdout(io.StringIO()):
            self.assertEqual(helper.transcriber("m.bin").cli, "/usr/local/bin/whisper-cli")
        with mock.patch.object(helper, "Whisper", lambda path: (lambda pcm: "in process")):
            self.assertEqual(getattr(helper.transcriber("m.bin"), "cli", ""), "")

    def test_a_disk_too_full_for_the_model_is_refused_before_any_download(self):
        home = tempfile.mkdtemp()
        opened = []
        with mock.patch.object(helper, "free_bytes", lambda folder: 900 * 1000 * 1000), \
                mock.patch.object(helper.urllib.request, "urlopen", lambda *a, **k: opened.append(a) or 1 / 0):
            evs = events(lambda: helper.main(["model", "--home", home, "--model", "large-v3-turbo"]))
        self.assertEqual(opened, [], "nothing was fetched")
        self.assertEqual(evs[-1]["event"], "error", evs)
        self.assertIn("not enough free disk space for ggml-large-v3-turbo.bin", evs[-1]["error"])
        self.assertIn("needs 1.7 GB", evs[-1]["error"])
        self.assertIn("0.9 GB free", evs[-1]["error"])
        self.assertEqual(os.listdir(os.path.join(home, "models")), [], "not even a .part")
        with mock.patch.object(helper, "free_bytes", lambda folder: 10 ** 12):
            helper.check_space(home, helper.MODELS["large-v3-turbo"]["bytes"], "large-v3-turbo")  # room: no error

    def test_install_checks_the_disk_before_fetching_the_model(self):
        tmp = tempfile.mkdtemp()
        opened = []
        with mock.patch.object(helper, "py_version", lambda p: (3, 12)), \
                mock.patch.object(helper, "venv_python", lambda home: os.path.join(home, "py")), \
                mock.patch.object(helper, "model_ok", lambda path, sha: path.endswith("silero_vad.onnx")), \
                mock.patch.object(helper, "free_bytes", lambda folder: 10 * 1000 * 1000), \
                mock.patch.object(helper.urllib.request, "urlopen", lambda *a, **k: opened.append(a) or 1 / 0), \
                mock.patch.object(helper, "run_step", lambda argv, step, limit: subprocess.CompletedProcess(argv, 0, "", "")):
            open(os.path.join(tmp, "py"), "w").close()
            evs = events(lambda: helper.main(["install", "--home", tmp, "--model", "base.en"]))
        self.assertEqual(opened, [])
        self.assertEqual(evs[-1]["event"], "error", evs)
        self.assertIn("not enough free disk space", evs[-1]["error"])
        self.assertFalse(helper.installed(tmp))

    def test_a_model_that_doesnt_match_its_checksum_is_refused_and_the_old_one_stays(self):
        import pathlib
        home = tempfile.mkdtemp()
        os.makedirs(os.path.join(home, "models"))
        with open(helper.model_path(home, "base.en"), "w") as f:
            f.write("the old model")
        bad = os.path.join(tempfile.mkdtemp(), "ggml-small.en.bin")
        with open(bad, "wb") as f:
            f.write(b"not small.en")
        models = copy.deepcopy(helper.MODELS)
        models["small.en"]["url"] = pathlib.Path(bad).as_uri()
        with mock.patch.object(helper, "MODELS", models):
            evs = events(lambda: helper.main(["model", "--home", home, "--model", "small.en"]))
        self.assertEqual(evs[-1]["event"], "error")
        self.assertIn("checksum", evs[-1]["error"])
        self.assertEqual(sorted(os.listdir(os.path.join(home, "models"))), ["ggml-base.en.bin"])
        with open(helper.model_path(home, "base.en")) as f:
            self.assertEqual(f.read(), "the old model")

    def test_a_model_is_fetched_with_progress(self):
        import hashlib
        import pathlib
        home = tempfile.mkdtemp()
        body = b"x" * 3000000
        src = os.path.join(tempfile.mkdtemp(), "m.bin")
        with open(src, "wb") as f:
            f.write(body)
        models = copy.deepcopy(helper.MODELS)
        models["small.en"].update(url=pathlib.Path(src).as_uri(), sha256=hashlib.sha256(body).hexdigest(), bytes=len(body))
        with mock.patch.object(helper, "MODELS", models):
            evs = events(lambda: helper.main(["model", "--home", home, "--model", "small.en"]))
        self.assertEqual(evs[-1], {"event": "model", "model": "small.en"})
        self.assertEqual(evs[-2], {"event": "progress", "done": len(body), "total": len(body)})
        self.assertTrue(os.path.exists(helper.model_path(home, "small.en")))


class ModelSwitchTest(unittest.TestCase):
    """The web UI's model choice: fetched and checked in the background, switched to only then, and the helper started
    again with it; a failed fetch keeps the old model."""

    def setUp(self):
        scratch_home()
        kept = copy.deepcopy(d.config)
        self.addCleanup(lambda: (d.config.clear(), d.config.update(kept)))
        self.addCleanup(lambda: voice.state.update(fetch=None, error=""))
        self.dir = tempfile.mkdtemp()
        self.fake = os.path.join(self.dir, "fake_model.py")
        p = mock.patch.object(voice, "helper_path", lambda: self.fake)
        p.start()
        self.addCleanup(p.stop)
        d.config.update(voice=False, voice_model="base.en")

    def write_fake(self, body):
        with open(self.fake, "w") as f:
            f.write("import json,os,sys\nargs=sys.argv\nhome=args[args.index('--home')+1]\n"
                    "name=args[args.index('--model')+1]\n" + body)

    def until(self, cond, timeout=5):
        end = time.time() + timeout
        while not cond() and time.time() < end:
            time.sleep(0.05)
        return cond()

    def test_a_new_model_is_switched_to_only_once_it_is_here(self):
        self.write_fake("import time\nprint(json.dumps({'event':'progress','done':1,'total':2}),flush=True)\ntime.sleep(0.3)\n"
                        "os.makedirs(os.path.join(home,'models'),exist_ok=True)\n"
                        "open(os.path.join(home,'models','ggml-small.en.bin'),'w').close()\n"
                        "print(json.dumps({'event':'model','model':name}),flush=True)\n")
        with mock.patch.object(voice._helper(), "installed", lambda home, model=None: model in (None, "base.en") or os.path.exists(voice._helper().model_path(home, model))):
            code, body = voice.choose_model("small.en")
            self.assertEqual((code, body), (200, {"ok": True, "fetching": "small.en"}))
            self.assertEqual(d.config["voice_model"], "base.en", "the old model until the new one is here")
            self.assertTrue(self.until(lambda: voice.snapshot()["fetch"] and voice.snapshot()["fetch"]["done"] == 1))
            self.assertEqual(voice.choose_model("large-v3-turbo")[0], 409, "one fetch at a time")
            self.assertTrue(self.until(lambda: d.config["voice_model"] == "small.en" and voice.snapshot()["fetch"] is None))
            self.assertEqual(voice.helper_args()[2], "small.en", "the helper is started again with it")
        try:
            os.remove(voice._helper().model_path(voice.home(), "small.en"))
        except OSError:
            pass

    def test_a_failed_fetch_keeps_the_old_model_and_says_so(self):
        self.write_fake("print(json.dumps({'event':'error','error':'small.en didn\\'t match its checksum'}),flush=True)\nsys.exit(2)\n")
        with mock.patch.object(voice._helper(), "installed", lambda home, model=None: model in (None, "base.en")):
            self.assertEqual(voice.choose_model("small.en")[0], 200)
            self.assertTrue(self.until(lambda: "couldn't fetch" in voice.state["error"]))
        self.assertEqual(d.config["voice_model"], "base.en")
        self.assertIn("checksum", voice.state["error"])
        self.assertIn("still using base.en", voice.state["error"])

    def test_a_disk_too_full_is_refused_at_once_and_the_old_model_stays(self):
        self.write_fake("raise SystemExit('the helper must not run')\n")
        with mock.patch.object(voice._helper(), "installed", lambda home, model=None: model in (None, "base.en")), \
                mock.patch.object(voice._helper(), "free_bytes", lambda folder: 500 * 1000 * 1000):
            code, body = voice.choose_model("large-v3-turbo")
        self.assertEqual(code, 507, body)
        self.assertIn("not enough free disk space for large-v3-turbo", body["error"])
        self.assertIn("needs 1.7 GB", body["error"])
        self.assertEqual(d.config["voice_model"], "base.en")
        self.assertIsNone(voice.snapshot()["fetch"])
        self.assertIsNone(voice._fetching[0], "a later choice isn't blocked")

    def test_a_model_already_here_needs_no_free_space(self):
        self.write_fake("print(json.dumps({'event':'model','model':name}),flush=True)\n")
        path = voice._helper().model_path(voice.home(), "small.en")
        os.makedirs(os.path.dirname(path), exist_ok=True)
        with open(path, "wb") as f:
            f.truncate(voice._helper().MODELS["small.en"]["bytes"])
        self.addCleanup(os.remove, path)
        with mock.patch.object(voice._helper(), "installed", lambda home, model=None: True), \
                mock.patch.object(voice._helper(), "free_bytes", lambda folder: 0):
            code, body = voice.choose_model("small.en")
            self.assertEqual((code, body), (200, {"ok": True, "fetching": "small.en"}), "the helper checks its sha256")
            self.assertTrue(self.until(lambda: voice._fetching[0] is None))

    def test_before_the_helper_is_installed_the_choice_is_only_saved(self):
        with mock.patch.object(voice._helper(), "installed", lambda home, model=None: False):
            self.assertEqual(voice.choose_model("small.en"), (200, {"ok": True, "model": "small.en"}))
        self.assertEqual(d.config["voice_model"], "small.en")
        self.assertEqual(voice.choose_model("tiny")[0], 400)

    def test_the_helper_is_started_with_the_model(self):
        d.config["voice_model"] = "small.en"
        self.assertEqual(voice.helper_args()[2], "small.en")
        d.config["voice_model"] = "nonsense"
        self.assertEqual(voice.helper_args()[2], "base.en", "a bad saved value falls back to the default")



class InstallStallTest(unittest.TestCase):
    """The web UI's "Install the voice helper", driven through voice.install() with a stand-in installer: the status
    names the step from the start, a quiet installer is ended and the error names the step it stalled at, and nothing
    leaves the status stuck at a step that isn't running."""

    def setUp(self):
        scratch_home()
        self.addCleanup(lambda: voice.state.update(helper="off", install="", error=""))
        self.dir = tempfile.mkdtemp()
        self.fake = os.path.join(self.dir, "fake_install.py")
        for p in (mock.patch.object(voice, "helper_path", lambda: self.fake),
                  mock.patch.object(voice, "INSTALL_STALL_S", 1.5),
                  mock.patch.object(voice, "applied", lambda: None)):
            p.start()
            self.addCleanup(p.stop)

    def write_fake(self, body):
        with open(self.fake, "w") as f:
            f.write("import json,os,sys,time\ndef step(s): print(json.dumps({'event':'install','step':s}),flush=True)\n" + body)

    def finished(self, timeout=15):
        end = time.time() + timeout
        while voice._installing[0] and time.time() < end:
            time.sleep(0.05)
        self.assertFalse(voice._installing[0], "the install ended")
        with voice._lock:
            return dict(voice.state)

    def test_the_status_names_the_step_from_the_start(self):
        self.write_fake("time.sleep(0.5)\n")
        voice.install()
        first = voice.snapshot()
        self.assertEqual(first["helper"], "installing")
        self.assertTrue(first["install"].startswith("starting the installer ("), first["install"])
        self.assertIn(voice.helper_python(), first["install"], "which Python runs it")
        self.finished()

    def test_an_installer_that_never_speaks_is_ended_and_the_error_names_the_step(self):
        self.write_fake("time.sleep(60)\n")
        started = time.time()
        voice.install()
        v = self.finished()
        self.assertLess(time.time() - started, 15)
        self.assertEqual((v["helper"], v["install"]), ("off", ""))
        self.assertIn('stalled at "starting the installer (', v["error"])
        self.assertIn("install.log", v["error"])

    def test_a_stall_mid_install_names_that_step(self):
        self.write_fake("step('installing numpy, onnxruntime, sounddevice, pywhispercpp')\ntime.sleep(60)\n")
        voice.install()
        v = self.finished()
        self.assertIn('stalled at "installing numpy, onnxruntime, sounddevice, pywhispercpp"', v["error"])
        with open(voice.install_log()) as f:
            self.assertIn("installing numpy", f.read(), "what it printed is kept")

    def test_a_busy_installer_that_keeps_reporting_is_not_ended(self):
        self.write_fake("for i in range(5):\n    step('installing (%ds)' % i); time.sleep(0.6)\nsys.exit(3)\n")
        voice.install()
        v = self.finished()
        self.assertNotIn("stalled", v["error"])
        self.assertIn("exited (3)", v["error"])

    def test_a_crash_says_what_it_printed(self):
        self.write_fake("step('checking the speech model base.en')\nraise RuntimeError('boom from the installer')\n")
        voice.install()
        v = self.finished()
        self.assertIn("boom from the installer", v["error"])
        self.assertEqual(v["helper"], "off")

    def test_an_unexpected_error_never_leaves_the_status_stuck(self):
        self.write_fake("step('done')\n")
        with mock.patch.object(voice.json, "loads", side_effect=TypeError("not an event")):
            voice.install()
            v = self.finished()
        self.assertEqual((v["helper"], v["install"]), ("off", ""))
        self.assertIn("not an event", v["error"])
        self.assertIn('failed at "starting the installer', v["error"])

    def test_a_failure_before_it_starts_never_blocks_the_next_click(self):
        with mock.patch.object(voice, "wanted_model", side_effect=RuntimeError("no config")):
            code, body = voice.install()
        self.assertEqual(code, 500)
        self.assertIn("no config", body["error"])
        self.assertFalse(voice._installing[0])
        self.write_fake("step('done')\n")
        self.assertEqual(voice.install(), (200, {"ok": True, "installing": True}))
        self.finished()

    def test_on_windows_the_installer_runs_with_python_not_pythonw(self):
        folder = tempfile.mkdtemp()
        for name in ("python.exe", "pythonw.exe"):
            open(os.path.join(folder, name), "w").close()
        w = os.path.join(folder, "pythonw.exe")
        self.assertEqual(voice.helper_python(w, windows=True), os.path.join(folder, "python.exe"))
        self.assertEqual(voice.helper_python(w, windows=False), w)
        lone = os.path.join(tempfile.mkdtemp(), "pythonw.exe")
        self.assertEqual(voice.helper_python(lone, windows=True), lone, "kept when there's no python.exe beside it")


class InstallStepsTest(unittest.TestCase):
    """The helper's own install: long steps say they are still going, and run no longer than their limit."""

    def test_a_long_step_says_it_is_still_going(self):
        with mock.patch.object(helper, "BUSY_EVERY_S", 0.2):
            out = []
            evs = events(lambda: out.append(helper.run_step([sys.executable, "-c", "import time; time.sleep(1); print('hi')"],
                                                            "installing numpy", 30)))
        self.assertEqual(out[0].returncode, 0)
        self.assertIn("hi", out[0].stdout)
        self.assertGreaterEqual(len(evs), 2, evs)
        self.assertTrue(all(e["event"] == "install" and e["step"].startswith("installing numpy (") for e in evs), evs)

    def test_a_step_over_its_limit_is_ended(self):
        with mock.patch.object(helper, "BUSY_EVERY_S", 0.2):
            started = time.time()
            with self.assertRaises(subprocess.TimeoutExpired):
                events(lambda: helper.run_step([sys.executable, "-c", "import time; time.sleep(30)"], "pip", 0.5))
        self.assertLess(time.time() - started, 10)

    def test_every_python_tried_is_named(self):
        with mock.patch.object(helper, "supported", lambda *a: ((3, 12),)), \
                mock.patch.object(helper.sys, "executable", "/py/13"), \
                mock.patch.object(helper.shutil, "which", lambda c: {"python3": "/py/slow"}.get(c)), \
                mock.patch.object(helper, "py_launcher_pythons", lambda ok: {(3, 12): "/py/launcher-12"}), \
                mock.patch.object(helper, "py_version", lambda p: {"/py/13": (3, 13)}.get(p)):
            out = []
            evs = events(lambda: out.append(helper.pick_python()))
        self.assertEqual(out, ["/py/launcher-12"], "found by the py launcher")
        tried = [e["step"] for e in evs]
        self.assertIn("finding a Python for the helper: trying /py/slow", tried)

    def test_install_names_its_first_step_before_anything_else(self):
        tmp = tempfile.mkdtemp()
        with mock.patch.object(helper, "pick_python", lambda given="": ""), \
                mock.patch.object(helper, "venv_python", lambda home: os.path.join(home, "none")):
            evs = events(lambda: helper.main(["install", "--home", tmp]))
        self.assertEqual(evs[0], {"event": "install", "step": "the installer is running"})
        self.assertTrue(evs[1]["step"].startswith("finding a Python"), evs)
        self.assertEqual(evs[-1]["event"], "error")


@unittest.skipUnless(os.environ.get("PEERLINK_DICTATE_HOME"), "a real transcription: set PEERLINK_DICTATE_HOME to an "
                     "installed helper home and run with its venv's python (CI's Voice job does, where the wheel installs)")
class LiveTranscriptionTest(unittest.TestCase):
    def test_base_en_transcribes_the_recording_in_process(self):
        try:
            import pywhispercpp  # noqa: F401
        except ImportError as err:
            self.skipTest(f"pywhispercpp has no wheel here ({err})")
        home = os.environ["PEERLINK_DICTATE_HOME"]
        evs = events(lambda: helper.main(["file", SPEECH, "--home", home, "--model", "base.en"]))
        text = " ".join(e.get("text", "") for e in evs if e["event"] == "text")
        self.assertIn("americans", text.lower(), evs)
        self.assertNotIn("error", [e["event"] for e in evs], evs)


@unittest.skipUnless(os.environ.get("PEERLINK_DICTATE_HOME"), "silero on the recording: set PEERLINK_DICTATE_HOME to an installed helper home, run with its venv")
class SileroTest(unittest.TestCase):
    def test_silero_finds_the_pauses_in_recorded_speech(self):
        home = os.environ["PEERLINK_DICTATE_HOME"]
        evs = events(lambda: helper.main(["file", SPEECH, "--home", home, "--no-text"]))
        self.assertEqual([e["event"] for e in evs], ["speech", "utterance", "speech", "utterance"])


if __name__ == "__main__":
    unittest.main()
