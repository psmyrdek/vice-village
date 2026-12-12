// Bug 3: chatting groups of one. Run with
//   npm run shot -- --state --vehicle foot --eval @artifacts/villagers-fixes/scripts/chat.js
// Per place and hour (14:00 and 21:00, clear): 4 fresh crowds (villagers('clear')), each read at
// 30, 300 and 900 frames. A group is the villagers whose spot is the same `chat:<group>`; a lone
// chatter is someone in the chat pose with nobody else of their group present.
(async () => {
  const vv = window.__vv;
  const places = [
    ['core-centre', [-12, 14, 200]],
    ['core-staszica', [-337, 240, 37]],
    ['zywiec-sienkiewicza', [1927, 2366, 187]],
    ['pietrzykowice', [-883, 2385, 203]],
    ['tresna', [2869, -2370, 117]],
    ['zadziele', [2761, 712, 220]],
  ];
  const out = {};
  const total = { reads: 0, groups: 0, lone: 0, loneInChatPose: 0, sizes: {} };
  for (const [name, pos] of places) {
    for (const time of [14, 21]) {
      const res = { reads: 0, groups: 0, lone: 0, loneInChatPose: 0, sizes: {}, examples: [] };
      for (let run = 0; run < 4; run++) {
        await vv.apply({ vehicle: 'foot', pos, snap: true, time, weather: 'clear' });
        vv.villagers('clear');
        let done = 0;
        for (const at of [30, 300, 900]) {
          await vv.frames(at - done);
          done = at;
          const v = vv.villagers(pos[0], pos[1], 400);
          const groups = new Map();
          for (const p of v.near) {
            if (!p.spot || !p.spot.startsWith('chat:')) continue;
            const g = groups.get(p.spot) ?? [];
            g.push(p);
            groups.set(p.spot, g);
          }
          res.reads++;
          for (const [key, g] of groups) {
            res.groups++;
            res.sizes[g.length] = (res.sizes[g.length] || 0) + 1;
            if (g.length === 1) {
              res.lone++;
              if (g[0].mode === 'chat') res.loneInChatPose++;
              if (res.examples.length < 5) res.examples.push({ key, mode: g[0].mode, pos: g[0].pos, frame: at });
            }
          }
          // Anyone in the chat pose whose group has nobody else in the chat pose
          for (const g of groups.values()) {
            const chatting = g.filter((p) => p.mode === 'chat');
            if (chatting.length === 1 && g.length > 1) res.loneInChatPose++;
          }
        }
      }
      out[`${name}/${time}h`] = res;
      total.reads += res.reads;
      total.groups += res.groups;
      total.lone += res.lone;
      total.loneInChatPose += res.loneInChatPose;
      for (const [k, n] of Object.entries(res.sizes)) total.sizes[k] = (total.sizes[k] || 0) + n;
    }
  }
  out.total = total;
  return JSON.stringify(out);
})();
