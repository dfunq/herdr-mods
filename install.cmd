@echo off
rem Install herdr mods from this clone into the herdr app. Options: --pull (update the clone first), --json.
rem Afterwards, the work toolbar's settings (gear) ^> herdr mods has Upgrade ^& re-install.
cd /d "%~dp0"
python installer\install.py %*
