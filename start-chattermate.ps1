$ErrorActionPreference = 'Stop'

$repo = Join-Path $PSScriptRoot 'chattermate.chat'
if (-not (Test-Path (Join-Path $repo 'docker-compose.yml'))) {
    throw "No encuentro el repositorio ChatterMate en: $repo"
}

if (-not (Get-Command docker -ErrorAction SilentlyContinue)) {
    throw 'Docker no está instalado. Instalá Docker Desktop para Windows, abrilo y volvé a ejecutar .\start-chattermate.ps1.'
}

Push-Location $repo
try {
    foreach ($envName in @('backend', 'frontend')) {
        $envFile = Join-Path $repo "$envName\.env"
        $example = Join-Path $repo "$envName\.env.example"
        if (-not (Test-Path $envFile)) {
            if (-not (Test-Path $example)) {
                throw "No existe la configuración de ejemplo: $example"
            }
            Copy-Item -LiteralPath $example -Destination $envFile
            Write-Host "Creado $envName/.env desde el ejemplo."
        }
    }

    & docker info *> $null
    if ($LASTEXITCODE -ne 0) {
        throw 'Docker está instalado pero el motor no responde. Iniciá Docker Desktop y volvé a ejecutar este script.'
    }

    & docker compose up --build -d
    if ($LASTEXITCODE -ne 0) {
        throw 'No se pudo iniciar ChatterMate. Revisá el mensaje de Docker y los registros con: docker compose logs -f'
    }

    Write-Host ''
    Write-Host 'ChatterMate está iniciando. Abrí http://localhost:3000 en el navegador.'
    Write-Host 'Para ver registros: docker compose logs -f'
    Write-Host 'Para parar: docker compose down'
}
finally {
    Pop-Location
}
