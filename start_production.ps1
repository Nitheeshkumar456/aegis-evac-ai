Write-Host "Building AEGIS-EVAC AI production frontend..." -ForegroundColor Cyan
Push-Location "$PSScriptRoot\frontend"
npm run build
if ($LASTEXITCODE -ne 0) { exit $LASTEXITCODE }
Pop-Location

Write-Host "Starting unified AEGIS-EVAC AI production server at http://127.0.0.1:8000 ..." -ForegroundColor Green
Push-Location "$PSScriptRoot\backend"
.\.venv\Scripts\uvicorn.exe app.main:app --host 0.0.0.0 --port 8000
Pop-Location

