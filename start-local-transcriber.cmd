@echo off
setlocal
set "ROOT=%~dp0"
set "HF_HUB_OFFLINE=1"
pushd "%ROOT%local-transcriber"
"%ROOT%local-transcriber\.venv\Scripts\python.exe" -m bilibili_transcriber.server
popd
endlocal
