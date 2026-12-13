# Burned

App de escritorio para Pokémon VGC (Pokémon Champions, Reg M-D), para jugar en Showdown y llevar tus estadísticas.

- **Jugar:** Pokémon Showdown dentro de la app. Tus partidas de VGC se registran solas al terminar (leads, a quién llevaste, equipo rival, Mega, resultado, Elo, OTS/CTS, Bo3). Panel lateral con el equipo rival y acceso a la calculadora. Manda tus equipos al Teambuilder de Showdown (carpeta Burned).
- **Panel, Partidas, Equipos, Calculadora, Multicalc, Velocidades, Optimizador de puntos, Mi PC y Sesiones.**
- **Pokepaste:** pega un enlace de pokepast.es y se importa el equipo. Las replays se importan con su enlace.
- **PDF:** hoja de preparación y hoja de equipo.

Tus datos se guardan en tu ordenador, en la carpeta de datos de la app.

## Instalar

Descarga el instalador de la pestaña **Actions** (último build) o de **Releases**.

- **Mac:** abre el `.dmg` y arrastra Burned a Aplicaciones. Como la app no está firmada, la primera vez haz clic derecho sobre Burned → Abrir. Si macOS dice que está dañada, ejecuta en Terminal: `xattr -cr /Applications/Burned.app`.
- **Windows:** ejecuta el `.exe`. Si SmartScreen avisa, pulsa «Más información» → «Ejecutar de todas formas».

## Desarrollo

```
npm install
npm start        # abre la app
npm test         # pruebas
npm run dist:mac | dist:win | dist:linux
```

Para publicar una versión: sube la versión en `package.json` y crea una etiqueta `vX.Y.Z`; GitHub Actions genera los instaladores y los adjunta a la release.

Los sprites vienen de [PokeAPI/sprites](https://github.com/PokeAPI/sprites) y van dentro de la app, en `renderer/sprites`.
