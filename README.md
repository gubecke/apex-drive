# APEX DRIVE — Sunset Circuit

A 3D coastal driving game with realistic vehicle physics, built with JavaScript, HTML and CSS.
It runs on PC and mobile.

**Play online:** https://gubecke.github.io/apex-drive/

![Three.js](https://img.shields.io/badge/Three.js-0.188-black) ![Rapier](https://img.shields.io/badge/Rapier-3D-orange) ![Vite](https://img.shields.io/badge/Vite-8-purple)

## Features

- **Realistic vehicle physics** with Rapier 3D: tyre grip, weight transfer, rear-wheel and all-wheel drive, handbrake drifts, counter-steer help, traction control and off-road surfaces.
- **Game modes:** Time Attack (10 gates; pick 1, 3 or 5 laps with sector times and a best-lap record), Duel (one lap on a grid against 1 to 3 AI rivals with Easy, Normal or Hard skill), Cup (three 4-round championships with 10/6/3 points, standings and unlockable next cups) and Free Roam, plus a drift score system with multiplier.
- **Cups:** Riviera Cup (starter), Coast Cup (pro) and Grand Cup (elite). Each round is a grid race against two rivals on a different circuit. Points are saved per round, the best result counts, and finishing a cup unlocks the next one. Cup champions get a style bonus.
- **Free Roam deliveries and photos:** 3 timed delivery runs (pick up, then reach the drop zone before the clock runs out) and 3 photo spots (stop inside the ring and hold still). Both pay style points and are saved per circuit.
- **Free Roam traffic:** slow civilian cars cruise the right lane on every circuit. Bumping one pushes your car, shakes the camera, throws sparks and makes the traffic car brake before driving on.
- **12 circuits and a select menu:** one island holds 12 layouts, from the original 993 m Sunset Circuit to the 338 m Corsa Corta. The CIRCUIT button on the main menu opens a card grid with a track outline, length, difficulty, region, blurb and your best time for each circuit. The start gantry, grandstand, minimap, banner text and rival pace all follow the selected circuit. Medal targets, the rival's cruise speed and the Free Roam goals scale with each layout.
- **Ghost car and split times:** Time Attack records each run. Your best lap becomes a translucent hologram ghost, and each gate shows a green or red time difference against that best run.
- **Free Roam goals:** 3 drift zones, 3 speed traps with bronze, silver and gold thresholds, and 12 hidden Sun Coins. Goals, best scores and collected coins are saved.
- **Garage and progression:** 5 cars (Falcon GT, Vortex RX, Bandit V8, Vipera SV, Calla 500) with 5 paints each, plus 4 unlockable premium paints and 3 car upgrades (Engine, Tyres, Brakes, 3 levels each) bought with style points. Upgrades change the real physics specs (torque, grip, brake force) per car. Drifting, goals, races, duels, cups, deliveries and photos fill a saved style bank, and 18 achievements give bonus points.
- **Gamepad support:** standard gamepads work with analog steering, triggers for throttle and brake, camera, reset, pause and vibration.
- **Music and sound:** three procedural radio stations (Sunset FM 100 BPM, Night Drive 112 BPM, Coast Radio 94 BPM) with a station button, separate effects and music volume sliders, and an optional coast ambience bed (waves, wind and gulls), plus synthesized engine, tyres, wind, gate whooshes, drift ticks, exhaust crackle and collisions.
- **Sunset island track:** start gantry, grandstands, village, mountains, sea, minimap, 4 camera views. Roads are closed loops on the same island, checked clear of houses and the lighthouse.
- **Procedural noise:** layered value noise, fBm and ridged noise shape the grass and sand colours, coastal dunes, shoreline, mountain ridges, boulders, shrubs, ocean ripples, shore foam and sky clouds.
- **Normal, roughness and ambient occlusion maps:** seamless maps are generated at startup from tileable noise. Normal maps add surface bumps to the asphalt, grass and sand, boulders and two scrolling layers of ocean wavelets. Roughness maps vary how polished or matte each surface looks, and AO maps darken crevices.
- **HDRI sky:** a procedural high dynamic range equirectangular sky (gradient, HDR sun, noise clouds, stars) is used as the visible sky, as image-based lighting and for car paint reflections.
- **Planar reflection:** the ocean reflects the real scene (mountains, lighthouse, boats, sky) through a mirrored camera rendered into a texture, on the high quality preset.
- **Soft shadows:** VSM shadow maps with a wide blur give soft penumbras around the car and scenery on HIGH; LOW uses the cheaper PCF filter.
- **Post-processing:** screen-space ambient occlusion, subtle bloom, volumetric sun shafts, camera motion blur, a teal-orange colour grade with vignette and film grain, and FXAA on HIGH. LOW keeps the colour grade and FXAA and skips the other passes.
- **Subsurface scattering:** a shader patch lets warm low sunlight wrap around and shine through thin surfaces: palm fronds, bushes, cypress trees and hot-air balloon fabric.
- **Atmospheric particles:** sunlit dust motes, drifting glowing embers and soft sea mist around the island.
- **PC and mobile:** keyboard, gamepad or touch controls; a fullscreen button in the menu and HUD with the F key; on-screen pedals and steering, including an analog slide steering pad and optional auto gas; remappable keyboard controls (throttle, brake, steering, handbrake, camera, reset, pause) from the pause menu; Small, Normal or Large HUD size; responsive layout in landscape and portrait; a rotate hint in portrait play; screen wake lock during races; and light vibration on gates, coins and impacts.
- **Installable and offline (PWA):** a web app manifest, app icon and a service worker let the game install to the home screen. After the first visit, the page loads and plays without a network connection; updates arrive on the next online visit.
- **Smart graphics and phone performance:** HIGH and LOW presets; phones and tablets start on LOW and can still pick HIGH. HIGH runs the full post-processing chain, VSM shadows at 2048 (1024 on phones), the 2048 px HDRI sky and the planar ocean reflection. LOW skips ambient occlusion, bloom, sun shafts, motion blur and planar reflections, uses PCF shadows at 1024, a 1024 px sky and fewer particles. If HIGH runs too slowly, the game drops to LOW automatically and says so. On phones the pixel ratio is capped (1.5x on HIGH, 1x on LOW), shadows and the water reflection refresh every other frame, the minimap redraws at 24 Hz, and the render resolution steps down (100% → 85% → 72% → 60%) when the frame rate stays low. Small static parts of cars, gates, the grandstand, the village and the mountains are merged per material to cut draw calls, and all materials are compiled during the loading screen to avoid shader hitches when a race starts.
- **Saved progress:** best lap times, best ghost per car, sector bests, cup standings, free roam goals, deliveries and photos, style bank, upgrades, unlocked paints, achievements, key bindings and settings are kept in the browser. Best times, ghosts and Free Roam goals are saved per circuit; the Sunset Circuit keeps the old save keys, so existing saves still work. A two-step RESET ALL DATA button in the pause menu erases every saved value.

The site is published with GitHub Pages. Each push to `main` rebuilds the game with the workflow in `.github/workflows/deploy.yml`.

## Run it locally

```bash
npm install
npm run dev
```

Open the address shown in the terminal (default: http://localhost:3000).

To make a production build:

```bash
npm run build
npm run preview
```

## Controls

| Action | PC | Gamepad | Mobile |
| --- | --- | --- | --- |
| Throttle | `W` or `↑` | RT | GAS |
| Brake / reverse | `S` or `↓` | LT | BRAKE |
| Steer | `A` `D` or `←` `→` | Left stick / D-pad | `<` `>` or steering pad |
| Handbrake / drift | `Space` | A / B | DRIFT |
| Camera | `C` | Y | Camera button |
| Reset to track | `R` | X | Reset button |
| Pause | `Esc` or `P` | Start | Pause button |
| Circuit / cup select | Menu buttons | — | Menu buttons |
| Remap keys | Pause → Controls | — | — |
| Volume, radio, ambience, auto gas, HUD size | Pause menu | — | Pause menu |
| Mute | `M` | — | Speaker button |
| Fullscreen | `F` | — | Fullscreen button |

Driving keys can be remapped in Pause → Controls: click a key, then press the new key. The arrow keys always drive and `Esc` always pauses.

## Project structure

```
index.html        page, menus and HUD markup
src/main.js       game loop, state machine, race logic, input, camera, HUD
src/vehicle.js    vehicle physics on top of Rapier raycast vehicle controller
src/car.js        car entity: body, lights, visual sync
src/carModel.js   procedural 3D car models
src/mergeUtil.js  merges small static meshes per material to cut draw calls
src/carSpecs.js   car specifications and medal targets
src/track.js      track path, gates, kerbs, start gantry
src/circuits.js   12 circuit layouts, track runtime, medal targets, rival pace and goal layouts
src/world.js      island terrain, sea, sky, village, lighting
src/noise.js      procedural value noise, fBm and ridged noise (JS and GLSL)
src/normalMaps.js seamless normal maps built from tileable noise
src/fx.js         tyre smoke, dust, skid marks, sparks
src/postfx.js     post-processing: AO, bloom, god rays, motion blur, colour grade, FXAA
src/hdriSky.js    procedural HDRI sky and environment map
src/waterReflection.js  planar reflection for the ocean
src/subsurface.js fake subsurface scattering / translucency for foliage and fabric
src/ambientParticles.js  dust motes, embers and sea mist particles
src/ghost.js      Time Attack ghost recorder, playback, ghost car mesh and split deltas
src/gamepad.js    gamepad polling, analog input mapping and rumble
src/autoperf.js   automatic frame-time monitor for the low quality fallback and dynamic resolution
src/goals.js      Free Roam drift zones, speed traps and Sun Coins
src/tasks.js      Free Roam delivery runs and photo spots
src/traffic.js    Free Roam civilian traffic
src/cups.js       3 cups, rounds, points and standings
src/rival.js      AI rival cars (multi-car grid, laps) and lap progress tracker
src/progression.js  style bank, premium paints, car upgrades and achievements
src/music.js      procedural radio music engine (3 stations)
src/audio.js      Web Audio synthesized sound and coast ambience
src/styles.css    interface styles for desktop, mobile landscape and portrait
public/manifest.webmanifest  web app manifest
public/sw.js      service worker for offline play
public/icon.svg   app icon
```

## Tech

- [Three.js](https://threejs.org/) for 3D rendering
- [Rapier](https://rapier.rs/) (`@dimforge/rapier3d-compat`) for physics
- [Vite](https://vite.dev/) for development and the production build
