@echo off
chcp 65001 >nul
setlocal EnableExtensions
cd /d "%~dp0"
title Instalar o Controle de Modelos
set NOVO=0

echo ============================================
echo   Controle de Modelos - instalação
echo ============================================
echo.

echo [1/7] Conferindo o winget, o instalador de programas do Windows...
where winget >nul 2>nul
if errorlevel 1 goto sem_winget
echo       Ok.
echo.

echo [2/7] Conferindo o Node.js...
where node >nul 2>nul
if not errorlevel 1 goto node_ok
echo       Não achei. Instalando o Node.js, pode demorar um pouco...
winget install -e --id OpenJS.NodeJS.LTS --accept-package-agreements --accept-source-agreements
if errorlevel 1 goto falhou
set NOVO=1
goto ffmpeg
:node_ok
echo       Ok, já está instalado.

:ffmpeg
echo.
echo [3/7] Conferindo o FFmpeg, usado nos vídeos e no editor de prévias...
where ffmpeg >nul 2>nul
if not errorlevel 1 goto ffmpeg_ok
echo       Não achei. Instalando o FFmpeg, pode demorar um pouco...
winget install -e --id Gyan.FFmpeg --accept-package-agreements --accept-source-agreements
if errorlevel 1 goto falhou
set NOVO=1
goto novo_check
:ffmpeg_ok
echo       Ok, já está instalado.

:novo_check
echo.
echo [4/7] Conferindo se o Windows já enxerga os programas novos...
if "%NOVO%"=="1" goto reabrir
echo       Ok.
echo.

echo [5/7] Instalando as peças do app com o npm, pode demorar alguns minutos...
call npm install
if errorlevel 1 goto falhou
echo       Ok.
echo.

echo [6/7] Codex, opcional: só serve para o agente de prévias e para o carrossel.
echo       Precisa de uma conta do ChatGPT. Sem ele, o resto do app funciona normalmente.
set RESP=
set /p RESP="       Quer instalar o Codex agora? Digite S para sim ou N para não: "
if /i not "%RESP%"=="S" goto atalho
where codex >nul 2>nul
if not errorlevel 1 goto codex_login
echo       Instalando o Codex...
call npm install -g @openai/codex
if errorlevel 1 goto falhou
:codex_login
echo       Vai abrir o navegador para você entrar com a sua conta do ChatGPT.
call codex login
echo.

:atalho
echo [7/7] Criando o atalho "Controle de Modelos" na Área de Trabalho...
rem O atalho abre o app direto (sem a janela preta do .bat), na Área de Trabalho e no menu Iniciar.
powershell -NoProfile -ExecutionPolicy Bypass -Command "$w=New-Object -ComObject WScript.Shell; foreach ($d in @([Environment]::GetFolderPath('Desktop'), [Environment]::GetFolderPath('Programs'))) { $s=$w.CreateShortcut($d+'\Controle de Modelos.lnk'); $s.TargetPath='%~dp0node_modules\electron\dist\electron.exe'; $s.Arguments='.'; $s.WorkingDirectory='%~dp0'; $s.IconLocation='%~dp0node_modules\electron\dist\electron.exe,0'; $s.Description='Controle de Modelos'; $s.Save() }"
if errorlevel 1 goto falhou
echo       Ok.
echo.
echo ============================================
echo   Pronto. Abra o Controle de Modelos pelo atalho
echo   e siga os Primeiros passos na Semana.
echo ============================================
echo.
pause
exit /b 0

:sem_winget
echo.
echo       O winget não está neste computador.
echo       Abra a Microsoft Store, procure por "Instalador de Aplicativo"
echo       e instale ou atualize. Depois dê dois cliques no instalar.bat de novo.
echo.
pause
exit /b 1

:reabrir
echo.
echo       Instalei programas novos. Esta janela ainda não enxerga eles.
echo       Feche esta janela e dê dois cliques no instalar.bat de novo.
echo.
pause
exit /b 0

:falhou
echo.
echo       Algo deu errado neste passo. Leia a mensagem acima.
echo       Se não entender, tire uma foto da tela e peça ajuda.
echo.
pause
exit /b 1
