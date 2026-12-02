# Prague 3D Flight Simulator

Jednoduchý 3D letecký simulátor běžící přímo v prohlížeči nad reálným výřezem okolí Prahy (60 × 60 km kolem LKPR). Svět je vykreslen čistě pomocí stínovaných barevných polygonů bez textur pro maximální rychlost a přehlednost.

## Funkce
- **Reálná data Prahy** ([`scripts/build-prague.mjs`](./scripts/build-prague.mjs)):
  - Výškopis z AWS Mapzen Terrarium DEM (`elevation.bin`) se zploštěním pod runwayemi.
  - Vektorové vrstvy z OpenFreeMap / OpenStreetMap (voda, lesy, město, hlavní tahy, letištní plochy).
  - 11 reálných letišť z OurAirports (`LKPR`, `LKLT`, `LKTC`, `LKKB`, `LKVO`, `LKBU` aj.) s dráhami, PAPI světly a ILS pro LKPR (`06`, `24`, `12`, `30`).
- **6-DoF komponentový letový model (120 Hz)** + datové konfigurace více letadel:
  - `Cessna 150M` (výchozí)
  - `Beechcraft Bonanza A36` (zatahovací podvozek)
- **Čisté vektorové SVG přístroje a ILS HUD** (rychloměr, příčný sklonoměr s kuličkou, výškoměr, kurz, VSI, pitch ladder, FPV, ILS Localizer + Glideslope).

## Ovládání
| Klávesa | Akce |
| :--- | :--- |
| `M` | Zapnutí / vypnutí myši jako kniplu (Pointer Lock; `Esc` také uvolní) |
| `↑` `↓` `←` `→` | Fallback: `↓` přitáhnout, `↑` potlačit, `←`/`→` klonění (roll) |
| `C` | Vycentrování virtuálního kniplu |
| `0` | Zapnutí / vypnutí motoru |
| `1`–`9` | Tah motoru (`1` = volnoběh, `9` = plný plyn) |
| `A` / `D` | Směrovka (yaw) a řízení příďového kola na zemi (v horní liště lze zapnout *Auto-Yaw*) |
| `W` / `S` / kolečko | Trim výškovky |
| `F` / `R` | Klapky: `F` vysunout +1, `R` stáhnout −1 |
| `G` | Podvozek (u letadel se zatahovacím podvozkem) |
| `,` / `.` | Levá / pravá brzda (nebo symetrická brzda) |
| `Mezerník` | Parkovací brzda (toggle) |
| `P` / `Backspace` | Pauza / Reset na zvolenou startovní pozici |

## Vývoj & nasazení (Vercel)
```bash
npm install
npm run dev          # Lokální vývojový server
npm run build        # Produkční build do dist/ (Vercel auto-detekuje Vite)
npm run data:prague  # Volitelné znovustažení a přegenerování dat Prahy
```
