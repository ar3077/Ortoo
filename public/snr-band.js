// snr-band.js - the one S/N rule, for the page (loaded before app.js) and for the
// server (require('./public/snr-band.js')): every S/N reading gets a band, a word
// and a number of signal bars (Ping, decisions of 2026-12-16, 5 and 8).
//
// From the VardeFM fork's level table (vardefm-link SNR_THRESHOLDS_DB plus its
// 1 dB margin, through Modem::predict_snr_db, narrow mode): the reading a speed
// level needs is about 8 dB for level 3 (16QAM), 12 for 4, 16 for 5 (64QAM) and
// 19 for 6, the top level. Below about 8 dB some level-1 bursts are not even
// detected (PROTOCOL.md 2.2). Wide mode is within 1.3 dB of these edges.
//   good  >= 16 dB      64QAM, the fastest speeds   3 bars, 4 from 19 dB
//   fair  8 to < 16 dB  16QAM, slower               2 bars
//   poor  < 8 dB        levels 0-2 only             1 bar
//   none  no reading    "not known"                 0 (4 dashed outlines)
// The band follows the number as shown: snrText(), one decimal, the one formatter
// for every S/N (the server's fmtDb is snrText): 15.95 shows "16.0", good; -0.04
// shows "0.0", never "-0.0".

(function (root) {
  'use strict';

  const SNR_GOOD_DB = 16;
  const SNR_FAIR_DB = 8;
  const SNR_TOP_DB = 19;

  // "16.0" for 15.95; null with no number (null, undefined, NaN, a string, Infinity).
  function snrText(db) {
    if (typeof db !== 'number' || !Number.isFinite(db)) return null;
    const r = Math.round(db * 10) / 10;
    return (r === 0 ? 0 : r).toFixed(1);
  }

  function snrBand(db) {
    const text = snrText(db);
    if (text === null) return { band: 'none', word: 'not known', bars: 0 };
    const shown = Number(text);
    if (shown >= SNR_GOOD_DB) return { band: 'good', word: 'good', bars: shown >= SNR_TOP_DB ? 4 : 3 };
    if (shown >= SNR_FAIR_DB) return { band: 'fair', word: 'fair', bars: 2 };
    return { band: 'poor', word: 'poor', bars: 1 };
  }

  const api = { snrBand, snrText, SNR_GOOD_DB, SNR_FAIR_DB, SNR_TOP_DB };
  if (typeof module === 'object' && module.exports) module.exports = api;
  else { root.snrBand = snrBand; root.snrText = snrText; }
}(this));
