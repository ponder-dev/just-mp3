import { icon, PALETTE as P } from '../../kit/house.mjs';
import fs from 'fs';
// a6: A3 with two changes only. Cassette redrawn as a real one (440 x 282 = 1.56 wide to tall, label over the top
// two thirds, one rounded window band with two round reels, trapezoid head bump on the bottom edge, two screws).
// File redrawn as a document (305 x 420 = 1 : 1.38), folded corner and accent wave kept, same overlap on the cassette's right.
const VAR = [['a7',330,406,240],['a8',350,400,250]];
for (const [ID, FW, FH, FT] of VAR) {
let n = 0, d = [];
const ramp = (st, x1, y1, x2, y2) => { const id = 'r' + (n++); d.push(`<linearGradient id="${id}" gradientUnits="userSpaceOnUse" x1="${x1}" y1="${y1}" x2="${x2}" y2="${y2}"><stop offset="0" stop-color="${st[0]}"/><stop offset="1" stop-color="${st[1]}"/></linearGradient>`); return `url(#${id})`; };
const vr = (st, x, y, w, h) => ramp(st, x, y, x + 0.12 * w, y + h);
const rect = (st, x, y, w, h, r, ex = '') => `<rect x="${x}" y="${y}" width="${w}" height="${h}" rx="${r}" fill="${vr(st, x, y, w, h)}" ${ex}/>`;
const disc = (st, cx, cy, r) => `<circle cx="${cx}" cy="${cy}" r="${r}" fill="${vr(st, cx - r, cy - r, 2 * r, 2 * r)}"/>`;
const CX = 450, CY = 580;
let a = '';
const BX = 215, BY = +(process.env.NONE || 0) || 440, BW = 440, BH = 282;   // 1.56
a += `<g transform="rotate(-6 ${CX} ${CY})">`;
a += rect(P.slate, BX, BY, BW, BH, 34);
a += rect(P.steel, BX + 30, BY + 22, BW - 60, 170, 20);                  // label: top two thirds (22 + 170 = 192 of 282)
a += rect(P.slate, BX + 80, BY + 66, BW - 160, 84, 42);                  // one rounded window band
a += disc(P.steel, BX + 140, BY + 108, 33) + disc(P.steel, BX + BW - 140, BY + 108, 33);   // two round reel windows
a += disc(P.slate, BX + 140, BY + 108, 14) + disc(P.slate, BX + BW - 140, BY + 108, 14);
// trapezoid head bump on the bottom edge
const tx = BX + BW / 2, tb = BY + BH, tt = tb - 52;
a += `<path d="M${tx - 85} ${tt} H${tx + 85} L${tx + 112} ${tb} H${tx - 112}Z" fill="${vr(P.steel, tx - 112, tt, 224, 52)}"/>`;
a += disc(P.steel, BX + 36, BY + BH - 30, 10) + disc(P.steel, BX + BW - 36, BY + BH - 30, 10);   // screws
a += `</g>`;
// document: plain upright sheet (no skew, no perspective), width FW x height FH, folded corner, wave and overlap kept
const R = 845, L = R - FW, T = FT, B = FT + FH, F = 100;
a += `<path d="M${L + 40} ${T} H${R - F} L${R} ${T + F} V${B - 40} Q${R} ${B} ${R - 40} ${B} H${L + 40} Q${L} ${B} ${L} ${B - 40} V${T + 40} Q${L} ${T} ${L + 40} ${T}Z" fill="${P.paper}"/>`;
a += `<path d="M${R - F} ${T} V${T + F - 35} Q${R - F} ${T + F} ${R - F + 35} ${T + F} H${R}Z" fill="${ramp(P.steel, R - F, T, R, T + F)}"/>`;
const wx = L + (FW - 196) / 2, wc = T + FH * 0.52;
a += rect(P.accent, wx, wc - 20, 34, 80, 17) + rect(P.accent, wx + 54, wc - 70, 34, 180, 17) + rect(P.accent, wx + 108, wc - 130, 34, 260, 17) + rect(P.accent, wx + 162, wc - 40, 34, 120, 17);
const art = `<g transform="translate(19 63) scale(.9) translate(-35 0)">${a}</g>`;
fs.writeFileSync(`justmp3-${ID}.svg`, icon(d.join(''), art));
}
