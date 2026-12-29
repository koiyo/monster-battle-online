// オンライン対人戦の選択フロー（ブロック／対象選択／手札選択）テスト
// 実行: npm run test:online
// 2クライアントを実サーバー（WebSocket）に接続し、決定的なカスタムデッキで
// 「攻撃→防御側のブロック選択」「選択待ち中の割り込み不可」などを検証する。
const { spawn } = require('child_process');
const WebSocket = require('ws');

const PORT = 3471;
const URL = `ws://localhost:${PORT}`;
let failures = 0;
let passes = 0;
function check(label, cond, extra = '') {
  console.log(`${cond ? '✅' : '❌'} ${label}${extra ? ' — ' + extra : ''}`);
  if (cond) passes++; else failures++;
}
const sleep = (ms) => new Promise(r => setTimeout(r, ms));

function client() {
  const ws = new WebSocket(URL);
  const c = { ws, inbox: [], waiters: [] };
  ws.on('message', (d) => {
    const m = JSON.parse(d);
    c.inbox.push(m);
    c.waiters = c.waiters.filter(w => !w(m));
  });
  // 呼び出し以降に届くメッセージだけを待つ（古い state の誤検出防止）
  c.waitNext = (pred, timeout = 8000) => new Promise((resolve, reject) => {
    const w = (m) => { if (pred(m)) { clearTimeout(t); resolve(m); return true; } return false; };
    const t = setTimeout(() => {
      c.waiters = c.waiters.filter(x => x !== w);
      reject(new Error('timeout waiting for message'));
    }, timeout);
    c.waiters.push(w);
  });
  c.send = (o) => ws.send(JSON.stringify(o));
  c.open = new Promise(r => ws.on('open', r));
  c.state = () => [...c.inbox].reverse().find(m => m.type === 'state' || m.type === 'joined').state;
  // 操作を送り、両クライアントへ state が届くまで待つ
  c.act = async (o, other) => {
    const mine = c.waitNext(m => m.type === 'state');
    const theirs = other ? other.waitNext(m => m.type === 'state') : null;
    c.send(o);
    await mine;
    if (theirs) await theirs;
    await sleep(30);
  };
  return c;
}

// 全カード同一性能の決定的デッキ（同名3枚制限のためIDだけ10種に分ける）
function loadout(prefix, def) {
  const cards = {};
  const deck = [];
  for (let i = 0; i < 10; i++) {
    const id = `${prefix}${i}`;
    cards[id] = JSON.parse(JSON.stringify(def));
    deck.push(id, id, id);
  }
  return { cards, deck };
}
const SHISOHAN = { type: 'follower', name: '思想犯', icon: '📚', color: '#c9a227', attr: '黄',
  cost: 2, atk: 1, hp: 2, text: '登場時　相手のモンスター一体を0/-1にする',
  fanfare: { debuffTarget: [0, -1] } };
const WARD = { type: 'follower', name: '守護壁', icon: '🛡️', color: '#b8b0a0', attr: '白',
  cost: 2, atk: 1, hp: 3, ward: true, text: '守護' };
const BRUTE = { type: 'follower', name: '突撃兵', icon: '⚔️', color: '#c0392b', attr: '赤',
  cost: 1, atk: 2, hp: 2, text: '' };
const NEMURU = { type: 'spell', name: 'ねむる', icon: '😴', color: '#d86a92', attr: '桃',
  cost: 2, text: '2枚引き、手札から1枚選んで捨てる。',
  fx: { drawThenChoice: { draw: 2, n: 1, returnToDeck: false } } };
const SNIPER = { type: 'follower', name: '弱体術師', icon: '🎯', color: '#c9a227', attr: '黄',
  cost: 1, atk: 1, hp: 2, text: '登場時　相手モンスター1体を0/-1する',
  fanfare: { debuffChoiceFoe: [0, -1] } };

const allClients = [];
async function makeRoom(def, prefix) {
  const A = client(); await A.open; allClients.push(A);
  A.send({ type: 'create', name: '先手側', loadout: loadout(prefix, def) });
  const jA = await A.waitNext(m => m.type === 'joined');
  const B = client(); await B.open; allClients.push(B);
  const aPlaying = A.waitNext(m => m.type === 'state' && m.state.phase === 'playing');
  B.send({ type: 'join', code: jA.code, name: '後手側', loadout: loadout(prefix, def) });
  await B.waitNext(m => m.type === 'joined');
  await aPlaying;
  await sleep(30);
  // 先攻はランダムなので手番側を動的に掴む
  const first = A.state().isMyTurn ? A : B;
  const second = first === A ? B : A;
  return { A, B, first, second };
}
// 手札の先頭カードを出す（全カード同一性能なので index 0 でよい）
async function playFirst(c, other, target) {
  await c.act({ type: 'play', handIndex: 0, target: target || null }, other);
}
async function endTurn(c, other) { await c.act({ type: 'end' }, other); }

(async () => {
  const server = spawn('node', ['server.js'], {
    env: { ...process.env, PORT, SHARED_CARDS_FILE: '/tmp/mb-online-test-shared.json' },
    stdio: 'pipe', cwd: __dirname + '/..',
  });
  try {
    await sleep(900);

    // ===== 1. 思想犯の攻撃→ブロックする（割り込み不可の確認込み） =====
    {
      const { first, second } = await makeRoom(SHISOHAN, 'shiso');
      await playFirst(first, second);            // 先攻：思想犯
      await endTurn(first, second);
      // 後攻：思想犯（登場時0/-1の対象は任意。対象なしで出す）
      await playFirst(second, first);
      await endTurn(second, first);
      const atkUid = first.state().me.field[0].uid;
      const blkUid = second.state().me.field[0].uid;
      await first.act({ type: 'attack', attackerUid: atkUid, target: { type: 'leader' } }, second);

      const ds = second.state();
      const as = first.state();
      check('対人・思想犯：防御側にブロック選択が届く',
        !!ds.pendingChoice && ds.pendingChoice.kind === 'block' &&
        ds.pendingChoice.attacker && ds.pendingChoice.attacker.name === '思想犯',
        JSON.stringify(ds.pendingChoice));
      check('対人・思想犯：攻撃側は選択待ち表示（自分の選択ではない）',
        !as.pendingChoice && !!as.waitingChoice && as.waitingChoice.kind === 'block');
      check('対人・思想犯：手札を捨てる選択肢は出ていない',
        ds.pendingChoice.kind !== 'discardFromHand' && as.me.hand.length === 4);

      // 選択待ち中の割り込み試行（攻撃側・防御側とも）
      const handBefore = first.state().me.hand.length;
      const fieldBefore = first.state().me.field.length;
      const hpBefore = second.state().me.hp;
      await first.act({ type: 'play', handIndex: 0 }, second);
      await first.act({ type: 'end' }, second);
      await first.act({ type: 'attack', attackerUid: atkUid, target: { type: 'leader' } }, second);
      await first.act({ type: 'choice', index: 0, uids: [] }, second); // 攻撃側が勝手に解決しようとする
      await second.act({ type: 'play', handIndex: 0 }, first);
      await second.act({ type: 'end' }, first);
      check('対人・ブロック待ち中：割り込み操作は全て拒否され状態が変わらない',
        !!second.state().pendingChoice && second.state().pendingChoice.kind === 'block' &&
        first.state().me.hand.length === handBefore &&
        first.state().me.field.length === fieldBefore &&
        second.state().me.hp === hpBefore &&
        first.state().isMyTurn === true);

      // 不正なブロック対象（いないuid）では解決しない
      await second.act({ type: 'choice', index: 0, uids: [999999999] }, first);
      check('対人・ブロック：いない対象では解決せず選択待ちのまま',
        !!second.state().pendingChoice && second.state().pendingChoice.kind === 'block');

      // 正しくブロックして戦闘解決
      await second.act({ type: 'choice', index: 0, uids: [blkUid] }, first);
      check('対人・思想犯：ブロックで戦闘が解決しリーダーは無傷',
        !second.state().pendingChoice && !first.state().waitingChoice &&
        second.state().me.hp === 20 && second.state().me.field.length === 1 &&
        second.state().me.field[0].hp === 1 && second.state().me.field[0].tapped === true,
        `hp=${second.state().me.hp} foeField=${second.state().me.field.length}`);
    }

    // ===== 2. ブロックしない =====
    {
      const { first, second } = await makeRoom(SHISOHAN, 'shiso');
      await playFirst(first, second);
      await endTurn(first, second);
      await playFirst(second, first);
      await endTurn(second, first);
      const atkUid = first.state().me.field[0].uid;
      await first.act({ type: 'attack', attackerUid: atkUid, target: { type: 'leader' } }, second);
      check('対人・ブロックしない：選択待ちになる',
        !!second.state().pendingChoice && second.state().pendingChoice.kind === 'block' &&
        second.state().pendingChoice.mustBlock === false);
      await second.act({ type: 'choice', index: 0, uids: [] }, first);
      check('対人・ブロックしない：リーダーに1ダメージが通る',
        !second.state().pendingChoice && second.state().me.hp === 19 &&
        first.state().foe.hp === 19);
    }

    // ===== 3. 守護必須ブロック =====
    {
      const { first, second } = await makeRoom(WARD, 'ward');
      await playFirst(first, second);
      await endTurn(first, second);
      await playFirst(second, first);
      await endTurn(second, first);
      const atkUid = first.state().me.field[0].uid;
      const wardUid = second.state().me.field[0].uid;
      await first.act({ type: 'attack', attackerUid: atkUid, target: { type: 'leader' } }, second);
      check('対人・守護：mustBlock のブロック選択が届く',
        !!second.state().pendingChoice && second.state().pendingChoice.kind === 'block' &&
        second.state().pendingChoice.mustBlock === true);
      await second.act({ type: 'choice', index: 0, uids: [] }, first);
      check('対人・守護：ブロックしない選択は拒否される',
        !!second.state().pendingChoice && second.state().me.hp === 20);
      await second.act({ type: 'choice', index: 0, uids: [wardUid] }, first);
      check('対人・守護：守護でブロックして解決する',
        !second.state().pendingChoice && second.state().me.hp === 20 &&
        second.state().me.field.length === 1 && second.state().me.field[0].tapped === true);
    }

    // ===== 4. タップ中への直接攻撃（割り込み不可）／アンタップ直接攻撃は不可 =====
    {
      const { first, second } = await makeRoom(BRUTE, 'brute');
      await playFirst(first, second); await playFirst(first, second); // 先攻2体
      await endTurn(first, second);
      await playFirst(second, first); await playFirst(second, first); // 後攻2体
      await endTurn(second, first);
      const atkUid = first.state().me.field[0].uid;
      const untappedUid = first.state().me.field[1].uid;
      await first.act({ type: 'attack', attackerUid: atkUid, target: { type: 'leader' } }, second);
      await second.act({ type: 'choice', index: 0, uids: [] }, first); // ブロックしない→攻撃側タップ
      check('対人・タップ：攻撃したモンスターはタップ状態になる',
        first.state().me.field.find(f => f.uid === atkUid).tapped === true);
      await endTurn(first, second);
      const myAtk = second.state().me.field[0].uid;
      // アンタップの相手モンスターへの直接攻撃は拒否
      await second.act({ type: 'attack', attackerUid: myAtk, target: { type: 'follower', uid: untappedUid } }, first);
      check('対人・タップ：アンタップへの直接攻撃は拒否され攻撃権も消費しない',
        first.state().me.field.length === 2 &&
        second.state().me.field.find(f => f.uid === myAtk).tapped === false &&
        !second.state().pendingChoice && !first.state().pendingChoice);
      // タップ中への直接攻撃はブロック選択なしで解決し反撃なし
      await second.act({ type: 'attack', attackerUid: myAtk, target: { type: 'follower', uid: atkUid } }, first);
      check('対人・タップ：タップ中への直接攻撃は割り込みなしで解決・反撃なし',
        !second.state().pendingChoice && !first.state().pendingChoice &&
        first.state().me.field.length === 1 &&
        second.state().me.field.find(f => f.uid === myAtk).hp === 2);
    }

    // ===== 5. 手札選択（ねむる：捨てる選択）の割り込み不可・不正選択 =====
    {
      const { first, second } = await makeRoom(NEMURU, 'nemuru');
      await playFirst(first, second); // ねむる：2ドロー→1枚捨てる選択待ち
      check('対人・手札選択：使用者に discardFromHand が届く',
        !!first.state().pendingChoice && first.state().pendingChoice.kind === 'discardFromHand',
        JSON.stringify(first.state().pendingChoice));
      check('対人・手札選択：相手側は waitingChoice 表示で自分の選択ではない',
        !second.state().pendingChoice && !!second.state().waitingChoice &&
        second.state().waitingChoice.kind === 'discardFromHand');
      const handBefore = first.state().me.hand.length;
      await second.act({ type: 'choice', index: 0, uids: [first.state().foe.handCount] }, first);
      await first.act({ type: 'end' }, second);
      await first.act({ type: 'play', handIndex: 0 }, second);
      check('対人・手札選択：相手の解決試行と本人の他操作は拒否される',
        !!first.state().pendingChoice && first.state().me.hand.length === handBefore &&
        first.state().isMyTurn === true);
      // 不正なuid（手札にない）では解決してはいけない
      await first.act({ type: 'choice', index: 0, uids: [999999999] }, second);
      check('対人・手札選択：手札にないuidでは解決せず選択待ちのまま',
        !!first.state().pendingChoice && first.state().me.hand.length === handBefore);
      // 空選択でも勝手にランダムで捨ててはいけない
      await first.act({ type: 'choice', index: 0, uids: [] }, second);
      check('対人・手札選択：空選択では解決せず選択待ちのまま',
        !!first.state().pendingChoice && first.state().me.hand.length === handBefore);
      const discardUid = first.state().me.hand[0].uid;
      await first.act({ type: 'choice', index: 0, uids: [discardUid] }, second);
      check('対人・手札選択：選んだ1枚を捨てて解決する',
        !first.state().pendingChoice && first.state().me.hand.length === handBefore - 1 &&
        !first.state().me.hand.some(c => c.uid === discardUid));
    }

    // ===== 6. 対象選択（登場時 targetFx）の割り込み不可 =====
    {
      const { first, second } = await makeRoom(SNIPER, 'sniper');
      await playFirst(first, second); // 相手場なし→対象選択なし
      check('対人・対象選択：対象不在なら選択待ちにならない', !first.state().pendingChoice);
      await endTurn(first, second);
      await playFirst(second, first); // 登場時：相手モンスター1体を選ぶ
      check('対人・対象選択：使用者に targetFx が届き相手は waitingChoice',
        !!second.state().pendingChoice && second.state().pendingChoice.kind === 'targetFx' &&
        !first.state().pendingChoice && !!first.state().waitingChoice);
      const targetUid = first.state().me.field[0].uid;
      await first.act({ type: 'choice', index: 0, uids: [targetUid] }, second);
      await second.act({ type: 'end' }, first);
      check('対人・対象選択：相手の解決試行と本人のターン終了は拒否される',
        !!second.state().pendingChoice && second.state().isMyTurn === true &&
        first.state().me.field[0].hp === 2);
      await second.act({ type: 'choice', index: 0, uids: [targetUid] }, first);
      check('対人・対象選択：選んだ相手モンスターが0/-1されて解決する',
        !second.state().pendingChoice && first.state().me.field[0].hp === 1);
    }
  } catch (e) {
    check('テスト完了まで到達', false, e.message);
  } finally {
    allClients.forEach(c => { try { c.ws.close(); } catch { } });
    server.kill();
  }
  console.log(`\n合計: ${passes + failures}件 / 合格 ${passes} / 失敗 ${failures}`);
  console.log(failures === 0 ? '🎉 全テスト合格' : `⚠️ ${failures}件の失敗`);
  process.exit(failures === 0 ? 0 : 1);
})();
