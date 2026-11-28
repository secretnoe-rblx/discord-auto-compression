@echo off
chcp 65001 >nul
title AutoCompress for Discord
powershell -NoProfile -ExecutionPolicy Bypass -File "%~dp0install.ps1"
