@echo off
rem HardFire con relay, ventana visible
cd /d "%~dp0"
start "" node_modules\electron\dist\electron.exe . --hardfire-visible
