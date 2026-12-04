@echo off
rem Runs model.py with the first Python 3 here: python3, python, or the py launcher.
rem A Microsoft Store stub named python3 or python fails the check and is skipped.
setlocal
for %%P in (python3 python) do (
  %%P -c "import sys; sys.exit(sys.version_info[0] != 3)" >nul 2>&1 && set "PY=%%P" && goto run
)
set "PY=py -3"
:run
%PY% "%~dp0model.py" %*
