// Page helper: ride(trailIndex, startS, seconds, {trick, mode}) steps the real game with the bot at the controls, rendering only the last frames.
window.ride = async (id, s, secs, o = {}) => {
  const L = window.LOAM, { createBot } = await import('/src/physics/bot.js'); if (!window._rode) { window._rode = 1; await new Promise(r => setTimeout(r, 1200)); L.game.play(); await new Promise(r => setTimeout(r, 1500)); }
  const bot = createBot(L.world, L.player.sim, { trick: !!o.trick }); bot.start(id, s); const gi = L.game.input; L.game.input = dt => bot.update(dt); Object.defineProperty(L.game, 'cameraMode', { configurable: true, get: () => o.mode || 'chase' });
  const R = L.R, rr = R.render; R.render = () => {}; const n = secs * 60 | 0; window.T0 = window.T0 || 5; L.cameraRig.snap?.(L.player.sim.state);
  for (let i = 0; i < n; i++) { if (i === n - 8) R.render = rr; L.frame(1 / 60, window.T0 += 1 / 60); } R.render = rr; L.game.input = gi;
  const st = L.player.sim.state; return JSON.stringify({ s: bot.s | 0, v: +st.speed.toFixed(1), air: st.airTime, crashed: st.crashed, calls: L.R.stats?.calls, tris: L.R.stats?.tris ?? L.R.stats?.triangles, stats: L.R.stats });
};
