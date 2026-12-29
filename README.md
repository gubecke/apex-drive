# APEX DRIVE — Sunset Circuit

A 3D coastal driving game with realistic vehicle physics, built with JavaScript, HTML and CSS.
It runs on PC and mobile.

**Play online:** https://gubecke.github.io/apex-drive/

![Three.js](https://img.shields.io/badge/Three.js-0.188-black) ![Rapier](https://img.shields.io/badge/Rapier-3D-orange) ![Vite](https://img.shields.io/badge/Vite-8-purple)

## Features

- **Realistic vehicle physics** with Rapier 3D: tyre grip, weight transfer, rear-wheel and all-wheel drive, handbrake drifts, counter-steer help, traction control and off-road surfaces.
- **Game modes:** Time Attack (10 gates), Duel Rival (one lap against an AI-driven Bandit) and Free Roam, plus a drift score system with multiplier.
- **12 circuits and a select menu:** one island holds 12 layouts, from the original 993 m Sunset Circuit to the 338 m Corsa Corta. The CIRCUIT button on the main menu opens a card grid with a track outline, length, difficulty, region, blurb and your best time for each circuit. The start gantry, grandstand, minimap, banner text and rival pace all follow the selected circuit. Medal targets, the rival's cruise speed and the Free Roam goals scale with each layout.
- **Ghost car and split times:** Time Attack records each run. Your best lap becomes a translucent hologram ghost, and each gate shows a green or red time difference against that best run.
- **Free Roam goals:** 3 drift zones, 3 speed traps with bronze, silver and gold thresholds, and 12 hidden Sun Coins. Goals, best scores and collected coins are saved.
- **Garage and progression:** 3 cars (Falcon GT, Vortex RX, Bandit V8) with 5 paints each, plus 4 unlockable premium paints bought with style points. Drifting, goals, races and duels fill a saved style bank, and 14 achievements give bonus points.
- **Gamepad support:** standard gamepads work with analog steering, triggers for throttle and brake, camera, reset, pause and vibration.
- **Music and sound:** a procedural sunset synthwave radio loop with its own switch, plus synthesized engine, tyres, wind, gate whooshes, drift ticks, exhaust crackle and collisions.
- **Sunset island track:** start gantry, grandstands, village, mountains, sea, minimap, 4 camera views. Roads are closed loops on the same island, checked clear of houses and the lighthouse.
- **Procedural noise:** layered value noise, fBm and ridged noise shape the grass and sand colours, coastal dunes, shoreline, mountain ridges, boulders, shrubs, ocean ripples, shore foam and sky clouds.
- **Normal, roughness and ambient occlusion maps:** seamless maps are generated at startup from tileable noise. Normal maps add surface bumps to the asphalt, grass and sand, boulders and two scrolling layers of ocean wavelets. Roughness maps vary how polished or matte each surface looks, and AO maps darken crevices.
- **HDRI sky:** a procedural high dynamic range equirectangular sky (gradient, HDR sun, noise clouds, stars) is used as the visible sky, as image-based lighting and for car paint reflections.
- **Planar reflection:** the ocean reflects the real scene (mountains, lighthouse, boats, sky) through a mirrored camera rendered into a texture, on the high quality preset.
- **Soft shadows:** VSM shadow maps with a wide blur give soft penumbras around the car and scenery.
- **Post-processing:** screen-space ambient occlusion, subtle bloom, volumetric sun shafts, camera motion blur, a teal-orange colour grade with vignette and film grain, and FXAA. Ambient occlusion and motion blur switch off on the low quality preset.
- **Subsurface scattering:** a shader patch lets warm low sunlight wrap around and shine through thin surfaces: palm fronds, bushes, cypress trees and hot-air balloon fabric.
- **Atmospheric particles:** sunlit dust motes, drifting glowing embers and soft sea mist around the island.
- **PC and mobile:** keyboard, gamepad or touch controls; a fullscreen button in the menu and HUD with the F key; on-screen pedals and steering; responsive layout in landscape and portrait; a rotate hint in portrait play; screen wake lock during races; and light vibration on gates, coins and impacts.
- **Smart graphics:** HIGH and LOW presets. If the HIGH preset runs too slowly, the game drops to LOW automatically and says so. Low quality turns off ambient occlusion, motion blur and planar reflections.
- **Saved progress:** best lap times, the best ghost per car, free roam goals, style bank, unlocked paints, achievements and settings are kept in the browser. Best times, ghosts and Free Roam goals are saved per circuit; the Sunset Circuit keeps the old save keys, so existing saves still work.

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
| Steer | `A` `D` or `←` `→` | Left stick / D-pad | `<` `>` |
| Handbrake / drift | `Space` | A / B | DRIFT |
| Camera | `C` | Y | Camera button |
| Reset to track | `R` | X | Reset button |
| Pause | `Esc` or `P` | Start | Pause button |
| Circuit select | Menu button | — | Menu button |
| Music on / off | — | — | Pause menu switch |
| Mute | `M` | — | Speaker button |
| Fullscreen | `F` | — | Fullscreen button |

## Project structure

```
index.html        page, menus and HUD markup
src/main.js       game loop, state machine, race logic, input, camera, HUD
src/vehicle.js    vehicle physics on top of Rapier raycast vehicle controller
src/car.js        car entity: body, lights, visual sync
src/carModel.js   procedural 3D car models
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
src/autoperf.js   automatic frame-time monitor for the low quality fallback
src/goals.js      Free Roam drift zones, speed traps and Sun Coins
src/rival.js      AI rival car and lap progress tracker for Duel mode
src/progression.js  style bank, premium paints and achievements
src/music.js      procedural synthwave music engine
src/audio.js      Web Audio synthesized sound
src/styles.css    interface styles for desktop, mobile landscape and portrait
```

## Tech

- [Three.js](https://threejs.org/) for 3D rendering
- [Rapier](https://rapier.rs/) (`@dimforge/rapier3d-compat`) for physics
- [Vite](https://vite.dev/) for development and the production build
