@echo off
rem deploy.bat - build the Studio and put it on the team server in one go
rem run it from anywhere:  wayforge\studio-web\deploy\deploy.bat
rem it asks for the server password twice (once to upload, once to install)

setlocal
set SERVER=team27@51.79.243.238
cd /d "%~dp0\..\.."

echo == building the website (also copies in the 3D viewer if it's built)
pushd studio-web
call npm.cmd run build || goto :fail
popd

echo == building the Navigator (Shri's site) too, so one run updates both sites
pushd navigator
rem install every time so new packages a teammate added (like three for the 3D view) get picked up
rem it is quick when nothing changed
call npm.cmd install --no-audit --no-fund || goto :fail
call npm.cmd run build || goto :fail
popd

echo == packing (engine source + website + Studio server + Kervin's API for the Navigator + MCP server)
if exist "%TEMP%\studio-upload.tgz" del "%TEMP%\studio-upload.tgz"
rem mcp: the MCP server for AI assistants, without its packages (installed on the server) or its sign-ins (kept there)
tar -czf "%TEMP%\studio-upload.tgz" --exclude=mcp/node_modules --exclude=mcp/data core studio-web/package.json studio-web/dist studio-web/server/server.mjs studio-web/src/lib studio-web/deploy backend/package.json backend/package-lock.json backend/tsconfig.json backend/src navigator/dist mcp tools/sit_surroundings.py || goto :fail

echo == uploading
scp "%TEMP%\studio-upload.tgz" %SERVER%:studio-upload.tgz || goto :fail

echo == installing on the server
ssh %SERVER% "mkdir -p ~/wayforge && rm -rf ~/wayforge/studio-web/dist ~/wayforge/navigator/dist && tar -xzf ~/studio-upload.tgz -C ~/wayforge && sed -i 's/\r$//' ~/wayforge/studio-web/deploy/*.sh && bash ~/wayforge/studio-web/deploy/setup-vm.sh" || goto :fail

echo.
echo Done. Studio: https://wayforgestudio.duckdns.org   Navigator: https://navigation.duckdns.org
rem keep the window open so you can read what happened (double clicking it would close it straight away)
pause
exit /b 0

:fail
echo.
echo Something failed, scroll up for the error.
pause
exit /b 1
