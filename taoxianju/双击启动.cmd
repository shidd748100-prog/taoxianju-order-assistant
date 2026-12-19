@echo off
chcp 65001 >nul
setlocal EnableExtensions DisableDelayedExpansion
pushd "%~dp0" || exit /b 1
set "TXJ_NODE="
for %%N in (node.exe) do if not "%%~$PATH:N"=="" call :check "%%~$PATH:N"
if not defined TXJ_NODE call :check "%ProgramFiles%\nodejs\node.exe"
if not defined TXJ_NODE call :check "%LOCALAPPDATA%\Programs\nodejs\node.exe"
if not defined TXJ_NODE call :check "%USERPROFILE%\.cache\codex-runtimes\codex-primary-runtime\dependencies\node\bin\node.exe"
if not defined TXJ_NODE (
  echo 本项目需要含 SQLite 的 Node.js 24 或更高版本。
  echo 请从 https://nodejs.org/ 安装 Node.js LTS，再双击本文件。
  set "RESULT=1"
  goto finish
)
if "%TXJ_ADMIN%"=="1" (
  "%TXJ_NODE%" ..\open-admin.cjs
) else (
  "%TXJ_NODE%" launch.js
)
set "RESULT=%ERRORLEVEL%"

:finish
popd
if not "%RESULT%"=="0" if not "%NO_BROWSER%"=="1" pause
exit /b %RESULT%

:check
if not exist "%~1" exit /b
"%~1" -e "process.exit(parseInt(process.versions.node,10) >= 24 && require('node:module').isBuiltin('node:sqlite') ? 0 : 1)" >nul 2>&1
if "%ERRORLEVEL%"=="0" set "TXJ_NODE=%~1"
exit /b
