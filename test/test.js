// 自動テスト：game.js の単体テスト（ルール）＋ WebSocket 統合テスト
// 実行: npm test （統合テストは内部でサーバーを別ポートで起動する）
const { spawn } = require('child_process');
const WebSocket = require('ws');
const game = require('../game');

let failures = 0;
let passes = 0;
function check(label, cond, extra = '') {
  console.log(`${cond ? '✅' : '❌'} ${label}${extra ? ' — ' + extra : ''}`);
  if (cond) passes++; else failures++;
}

/* ================= 単体テスト（game.js 直接） ================= */
function freshGame() {
  const g = game.newGame('A');
  game.startGame(g, 'B', null, 0);
  g.turnCount = 2; // 単体テストは先攻1ターン目の攻撃禁止に引っかからない状態から始める
  return g;
}
function setHand(p, defIds) {
  p.hand = defIds.map((d, i) => ({ uid: 900000 + Math.floor(Math.random() * 100000) + i, defId: d }));
}
let fUid = 500000;
function place(g, pi, defId, opts = {}) {
  const def = game.CARDS[defId];
  const f = {
    uid: fUid++, defId,
    atk: opts.atk != null ? opts.atk : def.atk,
    hp: opts.hp != null ? opts.hp : def.hp,
    maxHp: def.hp,
    sick: !!opts.sick, attacked: !!opts.attacked,
  };
  g.players[pi].field.push(f);
  return f;
}

// リーダーへ攻撃宣言し、防御側が blocker でブロックする（戦闘成立させる）
function attackBlocked(g, pi, attackerUid, blockerUid) {
  const r = game.attack(g, pi, attackerUid, { type: 'leader' });
  if (r.error) return r;
  if (g.pendingChoice && g.pendingChoice.kind === 'block') {
    return game.resolveChoice(g, 1 - pi, 0, blockerUid ? [blockerUid] : []);
  }
  return r;
}

function unitTests() {
  console.log('--- 単体テスト（ルール・効果） ---');
  // 初期状態
  {
    const g = freshGame();
    check('初期HPは両者20', g.players[0].hp === 20 && g.players[1].hp === 20);
    check('初期手札は先攻4枚・後攻5枚', g.players[0].hand.length === 4 && g.players[1].hand.length === 5);
    check('山札は先攻26枚・後攻25枚', g.players[0].deck.length === 26 && g.players[1].deck.length === 25);
    check('先手の初ターンは3コススタート（エネルギー3/最大3）', g.players[0].energy === 3 && g.players[0].maxEnergy === 3);
    check('先手はA（turn=0）でフェーズはplaying', g.turn === 0 && g.phase === 'playing');
  }
  // デッキ・カードプール構成
  {
    check('デッキは30枚', game.DECK_LIST.length === 30);
    const kinds = Object.keys(game.CARDS).filter(id => id !== 'slime_token');
    const followers = kinds.filter(id => game.CARDS[id].type === 'follower');
    const spells = kinds.filter(id => game.CARDS[id].type === 'spell');
    check('カードプールはモンスター13種＋スペル6種', followers.length === 13 && spells.length === 6, `F${followers.length}/S${spells.length}`);
    const count = (id) => game.DECK_LIST.filter(x => x === id).length;
    check('デッキ内訳（slime3/fireball2/dragon1）', count('slime') === 3 && count('fireball') === 2 && count('dragon') === 1);
  }
  // エネルギー成長とドロー
  {
    const g = freshGame();
    const [A, B] = g.players;
    game.endTurn(g, 0); // Bの1ターン目
    check('後手の初ターンも3コススタート', B.maxEnergy === 3 && B.energy === 3);
    check('後手はターン開始時に1ドロー（手札5→6）', B.hand.length === 6, `手札${B.hand.length}`);
    game.endTurn(g, 1); // Aの2ターン目
    check('2ターン目で最大エネルギーが4に増える', A.maxEnergy === 4 && A.energy === 4);
    check('先手も2ターン目からはドローする（手札4→5）', A.hand.length === 5);
    A.maxEnergy = 20;
    game.endTurn(g, 0); game.endTurn(g, 1);
    check('最大エネルギーは20で頭打ち（謎メンツ高コスト対応）', A.maxEnergy === 20);
  }
  // 召喚酔いと疾走
  {
    const g = freshGame();
    const [A, B] = g.players;
    setHand(A, ['wolf']); A.energy = 5;
    game.playCard(g, 0, 0);
    const wolf = A.field[0];
    check('モンスターを出すと場に残る', !!wolf && A.field.length === 1);
    const r = game.attack(g, 0, wolf.uid, { type: 'leader' });
    check('召喚酔い：出したターンは攻撃できない', !!r.error && B.hp === 20, r.error || '');
    setHand(A, ['assassin']);
    game.playCard(g, 0, 0);
    const asn = A.field.find(f => f.defId === 'assassin');
    g.turnCount = 1; // 先攻1ターン目に戻して確認
    const rFirst = game.attack(g, 0, asn.uid, { type: 'leader' });
    check('先攻1ターン目は疾走でも攻撃できない', !!rFirst.error && B.hp === 20, rFirst.error || '');
    game.endTurn(g, 0); game.endTurn(g, 1); // Aの2ターン目
    const r2 = game.attack(g, 0, asn.uid, { type: 'leader' });
    check('疾走：2ターン目以降は攻撃できる（B HP20→17）', !r2.error && B.hp === 17, `B HP${B.hp}`);
    check('攻撃したモンスターはタップする', asn.tapped === true);
  }
  // 戦闘の相打ち（攻撃力分を同時に与え合う）
  {
    const g = freshGame();
    const [A, B] = g.players;
    const wolf = place(g, 0, 'wolf');       // 3/2
    const knight = place(g, 1, 'knight');   // 2/3
    const rUntapped = game.attack(g, 0, wolf.uid, { type: 'follower', uid: knight.uid });
    check('アンタップのモンスターは直接攻撃できない', !!rUntapped.error, rUntapped.error || '');
    const r = attackBlocked(g, 0, wolf.uid, knight.uid);
    check('戦闘が成立する（リーダー攻撃をブロック）', !r.error, r.error || '');
    check('相打ち：両者とも破壊されて場から消える', A.field.length === 0 && B.field.length === 0,
      `A場${A.field.length}/B場${B.field.length}`);
    check('破壊されたモンスターは捨て札（墓地）へ', A.discard.some(c => c.defId === 'wolf') && B.discard.some(c => c.defId === 'knight'));
  }
  // ダメージを受けたモンスターは場に残り、体力が減ったまま
  {
    const g = freshGame();
    const [A, B] = g.players;
    const golem = place(g, 0, 'golem'); // 3/5
    const wolf = place(g, 1, 'wolf');   // 3/2
    attackBlocked(g, 0, golem.uid, wolf.uid);
    check('戦闘後も生き残ったモンスターは場に残る（ゴーレム体力5→2）',
      A.field.length === 1 && A.field[0].hp === 2, `体力${A.field[0] && A.field[0].hp}`);
    check('倒されたモンスターは消える', B.field.length === 0);
  }
  // 攻撃は1ターンに1回まで。次のターンには再度攻撃できる
  {
    const g = freshGame();
    const [A, B] = g.players;
    const wolf = place(g, 0, 'wolf');
    game.attack(g, 0, wolf.uid, { type: 'leader' });
    const r = game.attack(g, 0, wolf.uid, { type: 'leader' });
    check('同じモンスターは1ターンに2回攻撃できない', !!r.error && B.hp === 17);
    game.endTurn(g, 0); game.endTurn(g, 1);
    const r2 = game.attack(g, 0, wolf.uid, { type: 'leader' });
    check('次のターンには再び攻撃できる（B HP17→14）', !r2.error && B.hp === 14, `B HP${B.hp}`);
  }
  // 守護の強制
  {
    const g = freshGame();
    const [A, B] = g.players;
    const wolfA = place(g, 0, 'wolf');
    const knight = place(g, 1, 'knight'); // 守護
    const wolfB = place(g, 1, 'wolf');
    const r2 = game.attack(g, 0, wolfA.uid, { type: 'follower', uid: wolfB.uid });
    check('守護がいる間は他のモンスターを直接攻撃できない', !!r2.error && wolfB.hp === 2, r2.error || '');
    const r1 = game.attack(g, 0, wolfA.uid, { type: 'leader' });
    check('守護がいる間もリーダーへ攻撃宣言はできる（守護ブロック必須）',
      !r1.error && g.pendingChoice && g.pendingChoice.kind === 'block' && g.pendingChoice.mustBlock === true, r1.error || '');
    const rNo = game.resolveChoice(g, 1, 0, []);
    check('守護がいる間はブロックしない選択はできない', !!rNo.error, rNo.error || '');
    const rWrong = game.resolveChoice(g, 1, 0, [wolfB.uid]);
    check('守護がいる間は守護以外でブロックできない', !!rWrong.error, rWrong.error || '');
    const r3 = game.resolveChoice(g, 1, 0, [knight.uid]);
    check('守護でブロックすると戦闘になる（リーダーは無傷）', !r3.error && B.hp === 20, r3.error || '');
  }
  // ファンファーレ
  {
    const g = freshGame();
    const [A, B] = g.players;
    setHand(A, ['mage']); A.energy = 10;
    game.playCard(g, 0, 0);
    check('メイジのファンファーレ：相手リーダーに2ダメージ（20→18）', B.hp === 18, `B HP${B.hp}`);
    setHand(A, ['fairy']);
    const before = A.hand.length;
    game.playCard(g, 0, 0);
    check('フェアリーのファンファーレ：1枚ドロー（手札 -1+1）', A.hand.length === before, `手札${A.hand.length}`);
    A.hp = 15;
    setHand(A, ['unicorn']);
    game.playCard(g, 0, 0);
    check('ユニコーンのファンファーレ：リーダー3回復（15→18）', A.hp === 18, `A HP${A.hp}`);
    place(g, 1, 'goblin'); place(g, 1, 'slime'); // 1/1 と 1/2(体力2)
    setHand(A, ['dragon']); A.energy = 10;
    game.playCard(g, 0, 0);
    check('ドラゴンのファンファーレ：相手全体2ダメージでゴブリンは破壊・スライムは体力0で破壊',
      B.field.length === 0, `B場${B.field.length}`);
  }
  // ラストワード
  {
    const g = freshGame();
    const [A, B] = g.players;
    const skel = place(g, 0, 'skeleton'); // LW: 相手リーダーに1
    const wolf = place(g, 1, 'wolf');
    attackBlocked(g, 0, skel.uid, wolf.uid); // スケルトンの攻撃をオオカミがブロックして相打ち
    check('スケルトンのラストワード：相手リーダーに1ダメージ（20→19）', B.hp === 19, `B HP${B.hp}`);
  }
  {
    const g = freshGame();
    const [A, B] = g.players;
    const treant = place(g, 0, 'treant', { hp: 3 }); // LW: ミニスライムを出す（ゴーレムの反撃3で倒れるよう体力を3に）
    const golem = place(g, 1, 'golem');
    // ゴーレムではなくトレント側から攻撃して反撃で倒れる
    attackBlocked(g, 0, treant.uid, golem.uid);
    check('トレントのラストワード：ミニスライムが場に出る',
      A.field.some(f => f.defId === 'slime_token'), A.field.map(f => f.defId).join(','));
    check('生まれたミニスライムは召喚酔い状態', (A.field.find(f => f.defId === 'slime_token') || {}).sick === true);
  }
  {
    const g = freshGame();
    const [A, B] = g.players;
    const phoenix = place(g, 1, 'phoenix'); // Bのフェニックス LW: Aに2
    const wolf = place(g, 0, 'wolf');
    attackBlocked(g, 0, wolf.uid, phoenix.uid);
    check('フェニックスのラストワード：相手（A）リーダーに2ダメージ（20→18）', A.hp === 18, `A HP${A.hp}`);
  }
  // 場の上限5体
  {
    const g = freshGame();
    const [A] = g.players;
    for (let i = 0; i < 5; i++) place(g, 0, 'slime');
    setHand(A, ['slime']); A.energy = 5;
    const r = game.playCard(g, 0, 0);
    check('場が5体満員のときモンスターは出せない', !!r.error && A.field.length === 5, r.error || '');
    setHand(A, ['smite']);
    const r2 = game.playCard(g, 0, 0);
    check('場が満員でもスペルは使える', !r2.error, r2.error || '');
  }
  // スペル（ターゲット系・非ターゲット系）
  {
    const g = freshGame();
    const [A, B] = g.players;
    const golem = place(g, 1, 'golem'); // 3/5
    setHand(A, ['fireball']); A.energy = 10;
    const rNo = game.playCard(g, 0, 0);
    check('対象が必要なスペルは対象なしでは使えない', !!rNo.error);
    const rWrong = game.playCard(g, 0, 0, { side: 'own', uid: golem.uid });
    check('対象の陣営が違うと使えない', !!rWrong.error);
    game.playCard(g, 0, 0, { side: 'foe', uid: golem.uid });
    check('ファイアボール：相手モンスターに3ダメージ（体力5→2）', golem.hp === 2, `体力${golem.hp}`);
    setHand(A, ['execution']);
    game.playCard(g, 0, 0, { side: 'foe', uid: golem.uid });
    check('必殺の一撃：相手モンスターを破壊する', B.field.length === 0);
    const wolf = place(g, 0, 'wolf');
    setHand(A, ['powerup']);
    game.playCard(g, 0, 0, { side: 'own', uid: wolf.uid });
    check('パワーアップ：自分のモンスターを+2/+2（3/2→5/4）', wolf.atk === 5 && wolf.hp === 4 && wolf.maxHp === 4);
    setHand(A, ['smite']);
    game.playCard(g, 0, 0);
    check('スマイト：相手リーダーに4ダメージ（20→16）', B.hp === 16, `B HP${B.hp}`);
    A.hp = 19;
    setHand(A, ['heal']); A.energy = 10;
    game.playCard(g, 0, 0);
    check('ヒール：回復は最大HPを超えない（19+4→20）', A.hp === 20);
    place(g, 1, 'wolf'); place(g, 1, 'goblin'); place(g, 1, 'golem');
    setHand(A, ['meteor']); A.energy = 10;
    game.playCard(g, 0, 0);
    check('メテオ：相手全体3ダメージ（オオカミ・ゴブリン破壊、ゴーレムは体力2で残る）',
      B.field.length === 1 && B.field[0].defId === 'golem' && B.field[0].hp === 2,
      B.field.map(f => `${f.defId}:${f.hp}`).join(','));
  }
  // 手札上限・山札切れ
  {
    const g = freshGame();
    const [A] = g.players;
    setHand(A, ['slime', 'slime', 'slime', 'slime', 'slime', 'slime', 'slime', 'slime', 'slime']);
    const discardBefore = A.discard.length;
    game._internal.drawCards(g, A, 1, false);
    check('手札上限9枚：溢れたカードは捨て札へ', A.hand.length === 9 && A.discard.length === discardBefore + 1);
    A.deck = []; A.discard = [{ uid: 1, defId: 'slime' }];
    const hpBefore = A.hp;
    const drawn = game._internal.drawCards(g, A, 1, false);
    check('効果ドロー：山札が空ならLO負け',
      drawn === 0 && A.hp === 0 && A.lo === true && A.discard.length === 1);
  }
  // LO（ターン開始時に引けなければ負け）
  {
    const g = freshGame();
    const [A, B] = g.players;
    B.deck = [];
    game.endTurn(g, 0); // Bのターン開始ドローでLO
    check('LO：ターン開始時に山札が空なら負け', g.phase === 'over' && g.winner === 0);
  }
  // タップ中は反撃なし・自分のターン開始でアンタップ
  {
    const g = freshGame();
    const [A, B] = g.players;
    game.endTurn(g, 0); game.endTurn(g, 1); // Aの2ターン目（先攻初ターン攻撃禁止を回避）
    const atk = place(g, 0, 'wolf');
    const tf = place(g, 1, 'golem'); tf.tapped = true;
    const r = game.attack(g, 0, atk.uid, { type: 'follower', uid: tf.uid });
    check('タップ中のモンスターは反撃しない', !r.error && atk.hp === 2 && tf.hp === 2,
      `atk HP${atk.hp} / tf HP${tf.hp}`);
    game.endTurn(g, 0); // Bのターン開始
    check('自分のターン開始時にアンタップする', tf.tapped === false && tf.attacked === false);
  }
  // 勝敗判定
  {
    const g = freshGame();
    const [A, B] = g.players;
    B.hp = 4; setHand(A, ['smite']); A.energy = 5;
    game.playCard(g, 0, 0);
    check('相手リーダーのHP0で決着・勝者は攻撃側', g.phase === 'over' && g.winner === 0);
  }
  {
    // 両者同時HP0：お互いのスケルトンが相打ちし、両方のラストワードが同時に走る
    const g = freshGame();
    const [A, B] = g.players;
    A.hp = 1; B.hp = 1;
    const skelA = place(g, 0, 'skeleton');
    const skelB = place(g, 1, 'skeleton');
    attackBlocked(g, 0, skelA.uid, skelB.uid);
    check('両者同時HP0なら手番プレイヤーの勝ち', g.phase === 'over' && g.winner === 0,
      `winner=${g.winner} A HP${A.hp} B HP${B.hp}`);
  }
  // viewFor の秘匿
  {
    const g = freshGame();
    const [A] = g.players;
    place(g, 1, 'golem');
    setHand(A, ['dragon', 'meteor']); // 相手の場（ゴーレム）と重ならない手札に差し替えて検証
    const viewB = game.viewFor(g, 1);
    const expectedKeys = ['name', 'hp', 'maxhp', 'energy', 'maxEnergy', 'handCount', 'deckCount', 'field', 'fieldCard']; // fieldCardは公開情報
    check('相手ビューに手札プロパティが無い', !('hand' in viewB.foe));
    check('相手ビューは公開情報のキーだけ',
      JSON.stringify(Object.keys(viewB.foe).sort()) === JSON.stringify([...expectedKeys].sort()),
      Object.keys(viewB.foe).join(','));
    const foeJson = JSON.stringify(viewB.foe);
    check('相手ビューにAの手札のdefId/uidが漏れていない',
      !foeJson.includes('"dragon"') && !foeJson.includes('"meteor"') &&
      A.hand.every(c => !foeJson.includes(`"uid":${c.uid}`)) && !foeJson.includes('"hand"'));
    check('相手ビューには手札枚数だけが見える', viewB.foe.handCount === A.hand.length);
    const viewA = game.viewFor(g, 0);
    check('相手の場（モンスター）は公開情報として見える',
      viewA.foe.field.length === 1 && viewA.foe.field[0].defId === 'golem' && viewA.foe.field[0].hp === 5);
    check('自分のビューには手札の中身が含まれる',
      viewB.me.hand.every(c => c.name && typeof c.cost === 'number' && c.type));
  }
  // 手番でないプレイヤーの操作はエラー
  {
    const g = freshGame();
    check('相手ターン中のカード使用はエラー', !!game.playCard(g, 1, 0).error);
    check('相手ターン中のターン終了はエラー', !!game.endTurn(g, 1).error);
    const f = place(g, 1, 'wolf');
    check('相手ターン中の攻撃はエラー', !!game.attack(g, 1, f.uid, { type: 'leader' }).error);
  }
  // エネルギー不足・存在しない対象
  {
    const g = freshGame();
    const [A] = g.players;
    setHand(A, ['dragon']); A.energy = 3;
    check('エネルギー不足では出せない', !!game.playCard(g, 0, 0).error);
    const r = game.attack(g, 0, 424242, { type: 'leader' });
    check('存在しないモンスターでは攻撃できない', !!r.error);
  }
  // カード編集：サニタイズ（上限の丸め・危険な値の除外）
  {
    const stdCards = () => { const c = JSON.parse(JSON.stringify(game.CARDS)); delete c.slime_token; return c; };
    const raw = stdCards();
    raw.wolf.atk = 999; raw.wolf.hp = 0; raw.wolf.cost = 99; raw.wolf.name = 'あ'.repeat(40);
    raw.fireball.fx.dmgTarget = 999;
    const clean = game.sanitizeCardSet(raw);
    check('サニタイズ：攻撃力は上限15に丸める', clean.wolf.atk === 15, `atk=${clean.wolf.atk}`);
    check('サニタイズ：体力は下限1に丸める', clean.wolf.hp === 1, `hp=${clean.wolf.hp}`);
    check('サニタイズ：コストは上限20に丸める（謎メンツ対応）', clean.wolf.cost === 20, `cost=${clean.wolf.cost}`);
    check('サニタイズ：名前は24文字に切り詰める', clean.wolf.name.length === 24);
    check('サニタイズ：スペルの対象ダメージは上限15に丸める', clean.fireball.fx.dmgTarget === 15);

    const raw2 = stdCards();
    raw2.wolf.fanfare = { summon: 'dragon', dmgLeader: 3, unknownKey: 7 };
    raw2.wolf.ward = 'yes';
    const clean2 = game.sanitizeCardSet(raw2);
    check('サニタイズ：summonはトークン以外を除外（他の効果は残る）',
      clean2.wolf.fanfare && clean2.wolf.fanfare.summon === undefined && clean2.wolf.fanfare.dmgLeader === 3);
    check('サニタイズ：未知の効果キーは除外される', clean2.wolf.fanfare.unknownKey === undefined);
    check('サニタイズ：守護は真偽値trueのときだけ有効', clean2.wolf.ward === undefined);

    const raw3 = stdCards();
    raw3.slime_token = { type: 'follower', name: '偽トークン', icon: '👿', color: '#000000', cost: 0, atk: 99, hp: 99, text: '' };
    const clean3 = game.sanitizeCardSet(raw3);
    check('サニタイズ：トークンは編集できず標準定義が強制される',
      clean3.slime_token.name === 'ミニスライム' && clean3.slime_token.atk === 1);

    check('サニタイズ：名前が空のカードだけではセット不成立（null）',
      game.sanitizeCardSet({ bad: { type: 'follower', name: ' ', cost: 1, atk: 1, hp: 1 } }) === null);
    check('サニタイズ：カードでないデータは null',
      game.sanitizeCardSet(null) === null && game.sanitizeCardSet([1, 2]) === null);

    const raw4 = stdCards();
    raw4.fireball.fx = { healLeader: 3 };   // 対象不要の効果に変えたら needsTarget は外れる
    raw4.powerup.fx = { dmgTarget: 2 };     // 対象ありの効果に変えたら needsTarget='foe' になる
    const clean4 = game.sanitizeCardSet(raw4);
    check('サニタイズ：スペルの対象要否は効果から決め直す',
      clean4.fireball.needsTarget === undefined && clean4.powerup.needsTarget === 'foe');

    // 表記統一：保存済み・共有カードの旧表記も「モンスター」に置換される
    const raw5 = stdCards();
    raw5.wolf.name = '新しいフォロワー';
    raw5.wolf.text = '自分のフォロワー1体を強化する。相手フォロワー全体に1ダメージ。';
    raw5.fireball.text = '相手フォロワー1体に3ダメージ。';
    const clean5 = game.sanitizeCardSet(raw5);
    check('表記統一：保存済みカードの名前・効果文の「フォロワー」は「モンスター」になる',
      clean5.wolf.name === '新しいモンスター' &&
      clean5.wolf.text === '自分のモンスター1体を強化する。相手モンスター全体に1ダメージ。' &&
      clean5.fireball.text === '相手モンスター1体に3ダメージ。',
      `${clean5.wolf.name} / ${clean5.wolf.text} / ${clean5.fireball.text}`);
    check('表記統一：標準カード・効果説明に「フォロワー」が残っていない',
      !JSON.stringify(game.CARDS).includes('フォロワー') &&
      !Object.values(game.CARDS).some(d => game.describeCard(d).join('').includes('フォロワー')));
  }
  // カード編集：デッキ検証とフォールバック（resolveLoadout）
  {
    const stdCards = () => { const c = JSON.parse(JSON.stringify(game.CARDS)); delete c.slime_token; return c; };
    const none = game.resolveLoadout(null);
    check('持ち込みなし：標準セット・フォールバックではない', none.custom === false && none.fallback === false && none.cards === game.CARDS);
    const same = game.resolveLoadout({ cards: stdCards(), deck: game.DECK_LIST.slice() });
    check('標準と同一内容の持ち込み：カスタム扱いにならない', same.custom === false && same.fallback === false);

    const customCards = stdCards();
    customCards.wolf.name = 'オオカミ改';
    const ok = game.resolveLoadout({ cards: customCards, deck: game.DECK_LIST.slice() });
    check('有効なカスタム：採用され custom=true', ok.custom === true && ok.fallback === false && ok.cards.wolf.name === 'オオカミ改');

    const short29 = game.resolveLoadout({ cards: stdCards(), deck: game.DECK_LIST.slice(0, 29) });
    check('デッキ29枚：不成立で標準にフォールバック', short29.fallback === true && short29.cards === game.CARDS && short29.deckList.length === 30);
    const four = game.DECK_LIST.slice(); four[3] = 'slime'; // slime が4枚になる構成
    const over = game.resolveLoadout({ cards: stdCards(), deck: four });
    check('同名4枚：上限超過で標準にフォールバック', over.fallback === true);
    const withToken = game.DECK_LIST.slice(); withToken[0] = 'slime_token';
    check('トークンを含むデッキ：フォールバック', game.resolveLoadout({ cards: stdCards(), deck: withToken }).fallback === true);
    const withUnknown = game.DECK_LIST.slice(); withUnknown[0] = 'unknown_card';
    check('存在しないカードを含むデッキ：フォールバック', game.resolveLoadout({ cards: stdCards(), deck: withUnknown }).fallback === true);
    check('壊れたデータ（文字列）：フォールバック', game.resolveLoadout('garbage').fallback === true);
    check('カード側が壊れている：フォールバック', game.resolveLoadout({ cards: 42, deck: game.DECK_LIST.slice() }).fallback === true);
  }
  // カード編集：カスタムセット・カスタムデッキでの対戦
  {
    const customCards = JSON.parse(JSON.stringify(game.CARDS)); delete customCards.slime_token;
    customCards.mage.fanfare = { dmgLeader: 5 }; // メイジのファンファーレを2→5に編集
    const lo = game.resolveLoadout({ cards: customCards, deck: game.DECK_LIST.slice() });
    const g = game.newGame('A', lo);
    game.startGame(g, 'B', null, 0); // 相手は標準のまま
    const [A, B] = g.players;
    check('カスタム持ち込み側だけ customDeck=true', A.customDeck === true && B.customDeck === false);
    setHand(A, ['mage']); A.energy = 10;
    game.playCard(g, 0, 0);
    check('編集したファンファーレ数値が反映される（相手リーダー20→15）', B.hp === 15, `B HP${B.hp}`);
    const g2 = game.newGame('A', lo);
    game.startGame(g2, 'B', null, 0); g2.turnCount = 2;
    const all = [...g2.players[0].hand, ...g2.players[0].deck].map(c => c.defId).sort();
    check('カスタムデッキの構成どおりに山札＋手札が配られる',
      JSON.stringify(all) === JSON.stringify(game.DECK_LIST.slice().sort()));
    const viewA = game.viewFor(g, 0);
    check('ビューに customDeck フラグが含まれる', viewA.me.customDeck === true && game.viewFor(g, 1).me.customDeck === false);
  }
  // カード作成：新規カード（自作ID）のサニタイズ・持ち込み・対戦反映
  {
    const stdCards = () => { const c = JSON.parse(JSON.stringify(game.CARDS)); delete c.slime_token; return c; };
    const cards = stdCards();
    cards['custom_abc123'] = { type: 'follower', name: 'テストモンスター', icon: '🦖', color: '#123456', cost: 2, atk: 2, hp: 2, text: '自作カード。' };
    cards['custom_spell1'] = { type: 'spell', name: 'テストスペル', icon: '🪄', color: '#654321', cost: 1, fx: { dmgLeader: 3 }, text: '自作スペル。' };
    const deck = game.DECK_LIST.slice();
    deck[0] = 'custom_abc123'; deck[1] = 'custom_abc123'; deck[2] = 'custom_abc123'; // slime×3 → 自作モンスター×3
    deck[deck.indexOf('heal')] = 'custom_spell1'; // heal×1 → 自作スペル×1
    const lo = game.resolveLoadout({ cards, deck });
    check('自作カード入りの持ち込み：採用される（フォールバックしない）', lo.fallback === false && lo.custom === true);
    check('自作モンスターがサニタイズを通ってセットに残る',
      !!lo.cards['custom_abc123'] && lo.cards['custom_abc123'].atk === 2 && lo.cards['custom_abc123'].hp === 2 && lo.cards['custom_abc123'].cost === 2);
    check('自作スペルがサニタイズを通ってセットに残る',
      !!lo.cards['custom_spell1'] && lo.cards['custom_spell1'].fx.dmgLeader === 3);
    const g = game.newGame('A', lo);
    game.startGame(g, 'B', null, 0);
    const [A, B] = g.players;
    const allIds = [...A.hand, ...A.deck].map(c => c.defId);
    check('自作カードがデッキに3枚入っている', allIds.filter(id => id === 'custom_abc123').length === 3);
    setHand(A, ['custom_abc123']); A.energy = 10;
    const r1 = game.playCard(g, 0, 0);
    check('自作モンスターを場に出せる（2/2）', !r1.error && A.field.length === 1 && A.field[0].atk === 2 && A.field[0].hp === 2, r1.error || '');
    setHand(A, ['custom_spell1']);
    const hpBefore = B.hp;
    const r2 = game.playCard(g, 0, 0);
    check('自作スペルが発動する（相手リーダーに3ダメージ）', !r2.error && B.hp === hpBefore - 3, r2.error || '');
    const viewA = game.viewFor(g, 0);
    check('場の自作モンスターがビューに自作カード名で見える',
      viewA.me.field.length === 1 && viewA.me.field[0].name === 'テストモンスター');
  }
  // カード作成：IDのサニタイズ（不正なIDの振り直し）と重複回避
  {
    const raw = {
      'bad id!': { type: 'follower', name: 'バッド', cost: 1, atk: 1, hp: 1 },
      'ok_id-1': { type: 'follower', name: 'オーケー', cost: 1, atk: 1, hp: 1 },
      'custom_0': { type: 'follower', name: 'ゼロ', cost: 1, atk: 1, hp: 1 },
    };
    const clean = game.sanitizeCardSet(raw);
    const ids = Object.keys(clean).filter(id => id !== 'slime_token');
    check('サニタイズ：全IDが許可形式（[a-zA-Z0-9_-]{1,64}）に収まる',
      ids.every(id => /^[a-zA-Z0-9_-]{1,64}$/.test(id)), ids.join(','));
    check('サニタイズ：不正なIDは custom_ 形式に振り直され、既存の custom_0 と衝突しない',
      ids.filter(id => id.startsWith('custom_')).length === 2 && !!clean['ok_id-1'], ids.join(','));
    check('サニタイズ：振り直されてもカード自体は残る（3種＋トークン）',
      ids.length === 3 && !!clean.slime_token);
  }
  // カード作成：最大256種の切り捨て（謎メンツプリセット約144種を保持できる上限）
  {
    const stdCards = () => { const c = JSON.parse(JSON.stringify(game.CARDS)); delete c.slime_token; return c; };
    const raw = stdCards(); // 標準19種
    for (let i = 1; i <= 260; i++) {
      raw[`custom_${String(i).padStart(3, '0')}`] = { type: 'follower', name: `量産${i}`, cost: 1, atk: 1, hp: 1 };
    }
    const clean = game.sanitizeCardSet(raw);
    const kinds = Object.keys(clean).filter(id => id !== 'slime_token');
    check('サニタイズ：カードは最大256種で切り捨てられる', kinds.length === 256, `${kinds.length}種`);
    check('サニタイズ：上限内（custom_237）は残り、上限超過（custom_238）は切り捨てられる',
      !!clean['custom_237'] && !clean['custom_238']);
    const deckKept = game.DECK_LIST.slice();
    deckKept[0] = 'custom_001'; deckKept[1] = 'custom_001'; deckKept[2] = 'custom_001';
    check('上限内の自作カードを含むデッキ：採用される',
      game.resolveLoadout({ cards: raw, deck: deckKept }).fallback === false);
    const deckDropped = game.DECK_LIST.slice();
    deckDropped[0] = 'custom_260';
    check('切り捨てられたカードを含むデッキ：フォールバック',
      game.resolveLoadout({ cards: raw, deck: deckDropped }).fallback === true);
  }
  // 先攻・後攻のランダム決定
  {
    const g = game.newGame('A');
    game.startGame(g, 'B', null, 1); // 席1（後から参加した側）を先攻に指定
    check('先攻指定：席1を先攻にできる（turn=1・firstPlayer=1）', g.turn === 1 && g.firstPlayer === 1);
    check('先攻指定：先攻側だけ3コススタート、後攻はまだ始まっていない',
      g.players[1].energy === 3 && g.players[1].maxEnergy === 3 && g.players[0].maxEnergy === 0);
    check('先攻指定：ビューにも firstPlayer が両席とも同じ値で入る',
      game.viewFor(g, 0).firstPlayer === 1 && game.viewFor(g, 1).firstPlayer === 1);
    let seen0 = 0, seen1 = 0, okAll = true;
    for (let i = 0; i < 100; i++) {
      const gg = game.newGame('A'); game.startGame(gg, 'B');
      if (gg.firstPlayer === 0) seen0++; else if (gg.firstPlayer === 1) seen1++; else okAll = false;
      if (gg.turn !== gg.firstPlayer) okAll = false;
      if (gg.players[gg.firstPlayer].energy !== 3) okAll = false;
      if (gg.players[1 - gg.firstPlayer].maxEnergy !== 0) okAll = false;
      if (gg.players[gg.firstPlayer].hand.length !== 4 || gg.players[1 - gg.firstPlayer].hand.length !== 5) okAll = false;
    }
    check('ランダム先攻：100回中、先攻が両席とも現れる', seen0 > 0 && seen1 > 0, `席0:${seen0}回 席1:${seen1}回`);
    check('ランダム先攻：常に turn=firstPlayer・先攻だけ3コス・先攻4枚/後攻5枚', okAll);
  }
  // 複数効果：サニタイズで複数キーが保持される
  {
    const stdCards = () => { const c = JSON.parse(JSON.stringify(game.CARDS)); delete c.slime_token; return c; };
    const raw = stdCards();
    raw.fairy.fanfare = { draw: 1, dmgLeader: 2, healLeader: 3 };
    raw.treant.lastwords = { summon: 'slime_token', dmgLeader: 1 };
    raw.smite.fx = { dmgLeader: 4, draw: 1 };
    raw.fireball.fx = { dmgTarget: 3, dmgLeader: 2 };
    const clean = game.sanitizeCardSet(raw);
    check('複数効果：ファンファーレに3効果が共存する',
      clean.fairy.fanfare.draw === 1 && clean.fairy.fanfare.dmgLeader === 2 && clean.fairy.fanfare.healLeader === 3);
    check('複数効果：ラストワードに召喚＋ダメージが共存する（旧形式の summon 文字列は数値1＝1体に読み替える）',
      clean.treant.lastwords.summon === 1 && clean.treant.lastwords.dmgLeader === 1);
    check('複数効果：スペルにドロー＋リーダーダメージが共存し、対象不要のまま',
      clean.smite.fx.dmgLeader === 4 && clean.smite.fx.draw === 1 && clean.smite.needsTarget === undefined);
    check('複数効果：対象効果＋非対象効果が共存し、対象は相手モンスター',
      clean.fireball.fx.dmgTarget === 3 && clean.fireball.fx.dmgLeader === 2 && clean.fireball.needsTarget === 'foe');
    const raw2 = stdCards();
    raw2.powerup.fx = { buffTarget: [2, 2], dmgTarget: 3 };
    const clean2 = game.sanitizeCardSet(raw2);
    check('複数効果：自軍対象と相手対象が混在したら相手対象が優先され buffTarget は落ちる',
      clean2.powerup.fx.dmgTarget === 3 && clean2.powerup.fx.buffTarget === undefined && clean2.powerup.needsTarget === 'foe');
    const raw3 = stdCards();
    raw3.mage.fanfare = { dmgLeader: 0, draw: 1 };
    const clean3 = game.sanitizeCardSet(raw3);
    check('複数効果：値が0の効果キーは落とされる（drawだけ残る）',
      clean3.mage.fanfare.dmgLeader === undefined && clean3.mage.fanfare.draw === 1);
  }
  // 複数効果：対戦での同時発動
  {
    const customCards = JSON.parse(JSON.stringify(game.CARDS)); delete customCards.slime_token;
    customCards.mage.fanfare = { dmgLeader: 2, healLeader: 3 };
    customCards.smite.fx = { dmgLeader: 2, draw: 1 };
    const lo = game.resolveLoadout({ cards: customCards, deck: game.DECK_LIST.slice() });
    check('複数効果：複数効果入りの持ち込みが採用される', lo.fallback === false && lo.custom === true);
    const g = game.newGame('A', lo);
    game.startGame(g, 'B', null, 0);
    const [A, B] = g.players;
    A.hp = 10; setHand(A, ['mage']); A.energy = 10;
    game.playCard(g, 0, 0);
    check('複数効果：ファンファーレのダメージと回復が同時に発動（B 20→18、A 10→13）',
      B.hp === 18 && A.hp === 13, `A HP${A.hp}/B HP${B.hp}`);
    setHand(A, ['smite', 'slime']);
    game.playCard(g, 0, 0);
    check('複数効果：スペルのダメージとドローが同時に発動（B 18→16、手札は消費+ドローで2枚のまま）',
      B.hp === 16 && A.hand.length === 2, `B HP${B.hp}/手札${A.hand.length}`);
  }
  // マイナス効果：サニタイズ（対称範囲で保持・丸め）
  {
    const stdCards = () => { const c = JSON.parse(JSON.stringify(game.CARDS)); delete c.slime_token; return c; };
    const raw = stdCards();
    raw.mage.fanfare = { dmgLeader: -5 };
    raw.heal.fx = { healLeader: -3 };
    raw.fireball.fx = { dmgTarget: -99 };
    raw.powerup.fx = { buffTarget: [-3, -2] };
    raw.fairy.fanfare = { draw: -3 };
    raw.dragon.fanfare = { dmgAllFoe: -99 };
    const clean = game.sanitizeCardSet(raw);
    check('マイナス効果：dmgLeader -5 が保持される', clean.mage.fanfare.dmgLeader === -5);
    check('マイナス効果：healLeader -3 が保持される', clean.heal.fx.healLeader === -3);
    check('マイナス効果：dmgTarget -99 は下限 -15 に丸める', clean.fireball.fx.dmgTarget === -15, `${clean.fireball.fx.dmgTarget}`);
    check('マイナス効果：buffTarget [-3,-2] が保持される', JSON.stringify(clean.powerup.fx.buffTarget) === '[-3,-2]');
    check('マイナス効果：draw -3 が保持される', clean.fairy.fanfare.draw === -3);
    check('マイナス効果：dmgAllFoe -99 は下限 -10 に丸める', clean.dragon.fanfare.dmgAllFoe === -10);
  }
  // マイナス効果：対戦での処理（回復への反転・弱体化・クランプ）
  {
    const customCards = JSON.parse(JSON.stringify(game.CARDS)); delete customCards.slime_token;
    customCards.mage.fanfare = { dmgLeader: -2 };       // 相手リーダーを回復
    customCards.unicorn.fanfare = { healLeader: -3 };   // 自分リーダーにダメージ
    customCards.dragon.fanfare = { dmgAllFoe: -2 };    // 相手モンスター全体を回復
    customCards.fireball.fx = { dmgTarget: -3 };       // 対象の相手モンスターを回復
    customCards.powerup.fx = { buffTarget: [-2, -1] }; // 自分のモンスターを弱体化
    customCards.smite.fx = { buffTarget: [-9, 0] };    // 攻撃力を大きく下げる（対象は自軍に決め直される）
    customCards.heal.fx = { buffTarget: [0, -5] };     // 体力を大きく下げる（致死）
    customCards.fairy.fanfare = { draw: -1 };          // 手札を1枚捨てる
    const lo = game.resolveLoadout({ cards: customCards, deck: game.DECK_LIST.slice() });
    check('マイナス効果：マイナス効果入りの持ち込みが採用される', lo.fallback === false && lo.custom === true);
    const g = game.newGame('A', lo);
    game.startGame(g, 'B', null, 0);
    const [A, B] = g.players;
    A.energy = 10;
    B.hp = 15; A.energy = 10; setHand(A, ['mage']);
    game.playCard(g, 0, 0);
    check('マイナス効果：dmgLeader -2 は相手リーダーを回復する（15→17）', B.hp === 17, `B HP${B.hp}`);
    B.hp = 19; A.energy = 10; setHand(A, ['mage']);
    game.playCard(g, 0, 0);
    check('マイナス効果：回復は最大HPを超えない（19→20）', B.hp === 20, `B HP${B.hp}`);
    A.energy = 10; setHand(A, ['unicorn']);
    game.playCard(g, 0, 0);
    check('マイナス効果：healLeader -3 は自分リーダーにダメージ（20→17）', A.hp === 17, `A HP${A.hp}`);
    A.energy = 10; setHand(A, ['fairy', 'slime', 'wolf']);
    const discardBefore = A.discard.length;
    game.playCard(g, 0, 0);
    check('マイナス効果：draw -1 は手札をランダムに1枚捨てる（手札3→1、捨て札+1）',
      A.hand.length === 1 && A.discard.length === discardBefore + 1, `手札${A.hand.length}/捨て札${A.discard.length}`);
    const wolfB = place(g, 1, 'wolf', { hp: 1 }); // 体力1/2まで減っている
    const golemB = place(g, 1, 'golem');          // 体力5/5（満タン）
    A.energy = 10; setHand(A, ['dragon']);
    game.playCard(g, 0, 0);
    check('マイナス効果：dmgAllFoe -2 は相手モンスター全体を回復（オオカミ1→2、ゴーレムは最大体力で頭打ち）',
      wolfB.hp === 2 && golemB.hp === 5, `オオカミ${wolfB.hp}/ゴーレム${golemB.hp}`);
    wolfB.hp = 1; A.energy = 10; setHand(A, ['fireball']);
    game.playCard(g, 0, 0, { side: 'foe', uid: wolfB.uid });
    check('マイナス効果：dmgTarget -3 は対象を回復する（1→2、最大体力で頭打ち）', wolfB.hp === 2, `体力${wolfB.hp}`);
    const wolfA = place(g, 0, 'wolf'); // 3/2
    A.energy = 10; setHand(A, ['powerup']);
    game.playCard(g, 0, 0, { side: 'own', uid: wolfA.uid });
    check('マイナス効果：buffTarget [-2,-1] で弱体化（3/2→1/1、最大体力も1）',
      wolfA.atk === 1 && wolfA.hp === 1 && wolfA.maxHp === 1, `${wolfA.atk}/${wolfA.hp}`);
    A.energy = 10; setHand(A, ['smite']);
    game.playCard(g, 0, 0, { side: 'own', uid: wolfA.uid });
    check('マイナス効果：攻撃力は0未満にならない（1→0）', wolfA.atk === 0, `攻撃${wolfA.atk}`);
    const rAtk = game.attack(g, 0, wolfA.uid, { type: 'leader' });
    check('マイナス効果：攻撃力0のモンスターは攻撃できない', !!rAtk.error);
    const wolfA2 = place(g, 0, 'wolf'); // 3/2
    A.energy = 10; setHand(A, ['heal']);
    game.playCard(g, 0, 0, { side: 'own', uid: wolfA2.uid });
    check('マイナス効果：体力を0以下にする弱体化でモンスターは破壊され墓地へ',
      !A.field.some(f => f.uid === wolfA2.uid) && A.discard.some(c => c.defId === 'wolf'),
      `A場${A.field.length}`);
  }
  // 効果テキスト（ツールチップ用 fxText / describeFx）
  {
    const g = freshGame();
    const [A] = g.players;
    setHand(A, ['mage', 'knight']);
    const view = game.viewFor(g, 0);
    const mage = view.me.hand.find(c => c.defId === 'mage');
    check('fxText：手札カードに効果説明が含まれる（ファンファーレ）',
      Array.isArray(mage.fxText) && mage.fxText.some(t => t.includes('ファンファーレ') && t.includes('2ダメージ')),
      JSON.stringify(mage.fxText));
    const knight = view.me.hand.find(c => c.defId === 'knight');
    check('fxText：守護の説明が含まれる', knight.fxText.some(t => t.includes('守護')));
    place(g, 0, 'skeleton');
    const view2 = game.viewFor(g, 0);
    check('fxText：場のモンスターにも効果説明（ラストワード）が含まれる',
      view2.me.field.length === 1 && view2.me.field[0].fxText.some(t => t.includes('ラストワード')));
    check('describeFx：複数効果はすべて説明される',
      game.describeFx({ dmgLeader: 2, draw: 1 }).length === 2);
    check('describeFx：マイナス値は反転した意味の文になる',
      game.describeFx({ dmgLeader: -2 }).some(t => t.includes('回復')) &&
      game.describeFx({ buffTarget: [-1, -2] }).some(t => t.includes('-1/-2')) &&
      game.describeFx({ draw: -1 }).some(t => t.includes('捨てる')));
  }
  // 召喚数値：summon の数値＝出るミニスライムの数（サニタイズと後方互換）
  {
    const stdCards = () => { const c = JSON.parse(JSON.stringify(game.CARDS)); delete c.slime_token; return c; };
    const raw = stdCards();
    raw.treant.lastwords = { summon: 3 };
    raw.fairy.fanfare = { summon: 99 };
    raw.mage.fanfare = { summon: '2' };
    raw.wolf.fanfare = { summon: 0 };
    raw.goblin = { ...raw.goblin, fanfare: { summon: -2 } };
    const clean = game.sanitizeCardSet(raw);
    check('召喚数値：summon 3 はそのまま保持される（数＝出る数）', clean.treant.lastwords.summon === 3);
    check('召喚数値：summon 99 は上限5に丸める', clean.fairy.fanfare.summon === 5, `${clean.fairy.fanfare.summon}`);
    check('召喚数値：数値文字列 "2" も数として読む', clean.mage.fanfare.summon === 2);
    check('召喚数値：summon 0 は効果として落ちる', !clean.wolf.fanfare || clean.wolf.fanfare.summon === undefined);
    check('召喚数値：summon マイナスは効果として落ちる', !clean.goblin.fanfare || clean.goblin.fanfare.summon === undefined);
    check('召喚数値：説明文は「○体出す」になる',
      game.describeFx({ summon: 2 }).some(t => t.includes('ミニスライムを2体出す')));
    // 旧形式（'slime_token' 文字列）で保存された標準セットは、読み替え後に標準と同一＝カスタム扱いにならない
    const legacy = stdCards();
    legacy.treant.lastwords = { summon: 'slime_token' };
    const loLegacy = game.resolveLoadout({ cards: legacy, deck: game.DECK_LIST.slice() });
    check('召喚数値：旧形式で保存した標準セットはフォールバックせず標準扱いのまま',
      loLegacy.fallback === false && loLegacy.custom === false,
      `fallback=${loLegacy.fallback} custom=${loLegacy.custom}`);
    const loStd = game.resolveLoadout({ cards: stdCards(), deck: game.DECK_LIST.slice() });
    check('召喚数値：新形式（数値）の標準セットも標準扱い', loStd.custom === false && loStd.fallback === false);
  }
  // 召喚数値：対戦でその数だけミニスライムが出る
  {
    const customCards = JSON.parse(JSON.stringify(game.CARDS)); delete customCards.slime_token;
    customCards.treant.lastwords = { summon: 3 };
    const lo = game.resolveLoadout({ cards: customCards, deck: game.DECK_LIST.slice() });
    const g = game.newGame('A', lo);
    game.startGame(g, 'B', null, 0); g.turnCount = 2;
    const [A] = g.players;
    const treant = place(g, 0, 'treant', { hp: 3 });
    const golem = place(g, 1, 'golem');
    attackBlocked(g, 0, treant.uid, golem.uid); // 反撃3でトレントが倒れる
    check('召喚数値：summon 3 のラストワードでミニスライムが3体出る',
      A.field.filter(f => f.defId === 'slime_token').length === 3,
      A.field.map(f => f.defId).join(','));
    // 標準トレントは1体だけ
    const g2 = freshGame();
    const [A2] = g2.players;
    const treant2 = place(g2, 0, 'treant', { hp: 3 });
    const golem2 = place(g2, 1, 'golem');
    attackBlocked(g2, 0, treant2.uid, golem2.uid);
    check('召喚数値：標準トレントはミニスライム1体だけ出る',
      A2.field.filter(f => f.defId === 'slime_token').length === 1);
    // 場の上限を超える分は出ない
    const g3 = game.newGame('A', lo);
    game.startGame(g3, 'B', null, 0); g3.turnCount = 2;
    const [A3] = g3.players;
    for (let i = 0; i < 4; i++) place(g3, 0, 'slime');
    const treant3 = place(g3, 0, 'treant', { hp: 3 });
    const golem3 = place(g3, 1, 'golem');
    attackBlocked(g3, 0, treant3.uid, golem3.uid);
    check('召喚数値：場が5体上限なら空きの分だけ出る（4体＋1体）',
      A3.field.length === 5 && A3.field.filter(f => f.defId === 'slime_token').length === 1,
      `場${A3.field.length}`);
  }
  // 付与（grantLastwords）：サニタイズ
  {
    const stdCards = () => { const c = JSON.parse(JSON.stringify(game.CARDS)); delete c.slime_token; return c; };
    const raw = stdCards();
    raw.heal.fx = { grantLastwords: { draw: 1 } };
    raw.powerup.fx = { buffTarget: [1, 1], grantLastwords: { dmgLeader: 2 } };
    raw.fireball.fx = { dmgTarget: 3, grantLastwords: { draw: 1 } };
    raw.smite.fx = { grantLastwords: { dmgLeader: 99 } };
    raw.fairy.fanfare = { grantLastwords: { summon: 2 } };
    raw.skeleton.lastwords = { grantLastwords: { draw: 1 } };
    raw.mage.fanfare = { grantLastwords: { grantLastwords: { draw: 1 } } };
    const clean = game.sanitizeCardSet(raw);
    check('付与：スペルの付与が保持され、対象は自軍（own）になる',
      clean.heal.fx.grantLastwords.draw === 1 && clean.heal.needsTarget === 'own');
    check('付与：付与だけのスペルは対象が任意（isTargetOptional）',
      game.isTargetOptional(clean.heal) === true);
    check('付与：強化と付与は共存でき、その場合は対象が必須のまま',
      !!clean.powerup.fx.buffTarget && clean.powerup.fx.grantLastwords.dmgLeader === 2 &&
      clean.powerup.needsTarget === 'own' && game.isTargetOptional(clean.powerup) === false);
    check('付与：相手対象の効果と混在したら付与は落ち、対象は相手（foe）のまま',
      clean.fireball.fx.grantLastwords === undefined && clean.fireball.fx.dmgTarget === 3 && clean.fireball.needsTarget === 'foe');
    check('付与：内側の数値も上限に丸められる（99→10）', clean.smite.fx.grantLastwords.dmgLeader === 10);
    check('付与：ファンファーレの付与が保持され、モンスターにも対象（own）が付く',
      clean.fairy.fanfare.grantLastwords.summon === 2 && clean.fairy.needsTarget === 'own' &&
      game.isTargetOptional(clean.fairy) === true);
    check('付与：ラストワードの中の付与は落とされる（対象を選べないため）',
      !clean.skeleton.lastwords || clean.skeleton.lastwords.grantLastwords === undefined);
    check('付与：入れ子の付与は落とされる',
      !clean.mage.fanfare || clean.mage.fanfare.grantLastwords === undefined);
    check('付与：説明文に付与内容が含まれる',
      game.describeFx({ grantLastwords: { draw: 1 } }).some(t => t.includes('付与') && t.includes('ラストワード')));
  }
  // 付与：対戦での発動（スペル／ファンファーレ、対象任意、重ねがけ）
  {
    const customCards = JSON.parse(JSON.stringify(game.CARDS)); delete customCards.slime_token;
    customCards['gdraw'] = { type: 'spell', name: '付与：ドロー', icon: '🎁', color: '#336699', cost: 1, fx: { grantLastwords: { draw: 1 } }, text: '' };
    customCards['gslime'] = { type: 'spell', name: '付与：スライム', icon: '🎁', color: '#336699', cost: 1, fx: { grantLastwords: { summon: 2 } }, text: '' };
    customCards['granter'] = { type: 'follower', name: '付与者', icon: '🧙', color: '#336699', cost: 2, atk: 2, hp: 2, fanfare: { grantLastwords: { dmgLeader: 2 } }, text: '' };
    const lo = game.resolveLoadout({ cards: customCards, deck: game.DECK_LIST.slice() });
    check('付与：付与カード入りの持ち込みが採用される', lo.fallback === false && lo.custom === true);

    const g = game.newGame('A', lo);
    game.startGame(g, 'B', null, 0); g.turnCount = 2;
    const [A, B] = g.players;
    A.energy = 10;
    const wolf = place(g, 0, 'wolf'); // 3/2
    setHand(A, ['gdraw', 'slime']);
    const viewHand = game.viewFor(g, 0);
    const gdrawView = viewHand.me.hand.find(c => c.defId === 'gdraw');
    check('付与：手札の付与スペルは対象（own）・対象任意として見える',
      !!gdrawView && gdrawView.needsTarget === 'own' && gdrawView.targetOptional === true,
      JSON.stringify(gdrawView && { needsTarget: gdrawView.needsTarget, targetOptional: gdrawView.targetOptional }));
    const r1 = game.playCard(g, 0, 0, { side: 'own', uid: wolf.uid });
    check('付与：スペルで自軍モンスターにラストワードを付与できる',
      !r1.error && (wolf.granted || []).length === 1 && wolf.granted[0].draw === 1, r1.error || '');
    const viewB = game.viewFor(g, 1);
    check('付与：相手から見た場のモンスターにも付与が効果説明に出る',
      viewB.foe.field.length === 1 && viewB.foe.field[0].fxText.some(t => t.includes('付与')) &&
      viewB.foe.field[0].grantedCount === 1,
      JSON.stringify(viewB.foe.field[0] && viewB.foe.field[0].fxText));
    // 重ねがけ：もう1枚付与してから倒すと、両方発動する
    setHand(A, ['gdraw', 'slime']);
    game.playCard(g, 0, 0, { side: 'own', uid: wolf.uid });
    check('付与：同じモンスターに重ねて付与できる', (wolf.granted || []).length === 2);
    const golem = place(g, 1, 'golem'); // 3/5
    setHand(A, ['slime']);
    attackBlocked(g, 0, wolf.uid, golem.uid); // 反撃3でオオカミが倒れる
    check('付与：破壊されると付与ラストワードが発動する（ドロー×2で手札1→3）',
      A.hand.length === 3, `手札${A.hand.length}`);
    check('付与：発動後はモンスターごと場から消える', !A.field.some(f => f.uid === wolf.uid));

    // 付与（召喚）：倒れたらミニスライムが2体出る
    const g2 = game.newGame('A', lo);
    game.startGame(g2, 'B', null, 0); g2.turnCount = 2;
    const [A2] = g2.players;
    A2.energy = 10;
    const slime = place(g2, 0, 'slime'); // 1/2
    setHand(A2, ['gslime']);
    game.playCard(g2, 0, 0, { side: 'own', uid: slime.uid });
    const golem2 = place(g2, 1, 'golem');
    attackBlocked(g2, 0, slime.uid, golem2.uid); // 反撃3でスライムが倒れる
    check('付与：付与した「ミニスライムを2体出す」が破壊時に発動する',
      A2.field.filter(f => f.defId === 'slime_token').length === 2,
      A2.field.map(f => f.defId).join(','));

    // 対象なし・不正な対象
    const g3 = game.newGame('A', lo);
    game.startGame(g3, 'B', null, 0); g3.turnCount = 2;
    const [A3] = g3.players;
    A3.energy = 10;
    setHand(A3, ['gdraw']);
    const rNo = game.playCard(g3, 0, 0);
    check('付与：対象を選ばなくてもスペル自体は使える（付与だけ発動しない）', !rNo.error && A3.field.length === 0, rNo.error || '');
    const wolf3 = place(g3, 0, 'wolf');
    setHand(A3, ['gdraw']);
    const rBad = game.playCard(g3, 0, 0, { side: 'own', uid: 424242 });
    check('付与：存在しない対象を指定するとエラーでカードは消費されない',
      !!rBad.error && A3.hand.length === 1 && (wolf3.granted || []).length === 0);
    const rFoe = game.playCard(g3, 0, 0, { side: 'foe', uid: wolf3.uid });
    check('付与：相手側を指定するとエラー', !!rFoe.error && A3.hand.length === 1);

    // ファンファーレ付与
    const g4 = game.newGame('A', lo);
    game.startGame(g4, 'B', null, 0); g4.turnCount = 2;
    const [A4, B4] = g4.players;
    A4.energy = 10;
    const wolf4 = place(g4, 0, 'wolf');
    setHand(A4, ['granter']);
    const rG = game.playCard(g4, 0, 0, { side: 'own', uid: wolf4.uid });
    check('付与：ファンファーレで場の自軍モンスターに付与できる',
      !rG.error && (wolf4.granted || []).length === 1 && wolf4.granted[0].dmgLeader === 2, rG.error || '');
    setHand(A4, ['granter']);
    const rG2 = game.playCard(g4, 0, 0); // 対象なしでも出せる
    check('付与：ファンファーレ付与は対象なしでもモンスターを出せる', !rG2.error && A4.field.length === 3, rG2.error || '');
    setHand(A4, ['granter']);
    const rG3 = game.playCard(g4, 0, 0, { side: 'own', uid: 424242 });
    check('付与：ファンファーレで存在しない対象を指定するとエラーで出せない',
      !!rG3.error && A4.hand.length === 1 && A4.field.length === 3);
    const golem4 = place(g4, 1, 'golem');
    attackBlocked(g4, 0, wolf4.uid, golem4.uid); // オオカミが倒れる
    check('付与：ファンファーレで付けたラストワードも破壊時に発動（B 20→18）', B4.hp === 18, `B HP${B4.hp}`);
  }
}

/* ================= 統合テスト（WebSocket） ================= */
const PORT = 3467;
const URL = `ws://localhost:${PORT}`;
function client() {
  const ws = new WebSocket(URL);
  const c = { ws, inbox: [], waiters: [] };
  ws.on('message', (d) => {
    const m = JSON.parse(d);
    c.inbox.push(m);
    c.waiters = c.waiters.filter(w => !w(m));
  });
  c.waitFor = (pred, timeout = 8000) => new Promise((resolve, reject) => {
    const found = c.inbox.find(pred);
    if (found) return resolve(found);
    const w = (m) => { if (pred(m)) { clearTimeout(t); resolve(m); return true; } return false; };
    const t = setTimeout(() => reject(new Error('timeout waiting for message')), timeout);
    c.waiters.push(w);
  });
  c.send = (o) => ws.send(JSON.stringify(o));
  c.open = new Promise(r => ws.on('open', r));
  return c;
}
const latestState = (c) => [...c.inbox].reverse().find(m => m.type === 'state' || m.type === 'joined');
const sleep = (ms) => new Promise(r => setTimeout(r, ms));

// 貪欲な自動プレイ（1手だけ進める）。進めたら true。
function greedyAct(c, s) {
  if (s.pendingChoice) {
    const pc = s.pendingChoice;
    if (pc.kind === 'block') {
      const ward = s.me.field.find(f => f.ward && !f.tapped && !f.cantBlock);
      c.send({ type: 'choice', index: 0, uids: pc.mustBlock && ward ? [ward.uid] : [] });
    } else if (pc.kind === 'targetFx' || pc.kind === 'dmgChoiceFoe') {
      const pool = pc.side === 'own' ? s.me.field : pc.side === 'any' ? [...s.me.field, ...s.foe.field] : s.foe.field;
      const filtered = pool.filter(f => (pc.atkAtMost == null || f.atk <= pc.atkAtMost) && f.uid !== pc.excludeUid);
      c.send({ type: 'choice', index: 0, uids: filtered.slice(0, Math.min(pc.n || 1, filtered.length)).map(f => f.uid) });
    } else if (pc.kind === 'returnToDeck' || pc.kind === 'discardFromHand') {
      c.send({ type: 'choice', index: 0, uids: s.me.hand.slice(0, pc.n || 1).map(x => x.uid) });
    } else c.send({ type: 'choice', index: 0, uids: null });
    return true;
  }
  let i = s.me.hand.findIndex(x => x.type === 'follower' && x.cost <= s.me.energy && s.me.field.length < 5);
  if (i >= 0) { c.send({ type: 'play', handIndex: i }); return true; }
  i = s.me.hand.findIndex(x => x.needsTarget === 'foe' && x.cost <= s.me.energy);
  if (i >= 0 && s.foe.field.length) {
    const t = s.foe.field.reduce((a, b) => (b.atk > a.atk ? b : a));
    c.send({ type: 'play', handIndex: i, target: { side: 'foe', uid: t.uid } }); return true;
  }
  i = s.me.hand.findIndex(x => x.needsTarget === 'own' && x.cost <= s.me.energy);
  if (i >= 0 && s.me.field.length) {
    const t = s.me.field.reduce((a, b) => (b.atk > a.atk ? b : a));
    c.send({ type: 'play', handIndex: i, target: { side: 'own', uid: t.uid } }); return true;
  }
  i = s.me.hand.findIndex(x => x.type === 'spell' && !x.needsTarget && x.cost <= s.me.energy);
  if (i >= 0) { c.send({ type: 'play', handIndex: i }); return true; }
  const atk = s.me.field.find(f => f.canAttack);
  if (atk) {
    c.send({ type: 'attack', attackerUid: atk.uid, target: { type: 'leader' } });
    return true;
  }
  c.send({ type: 'end' });
  return true;
}

async function integrationTests() {
  console.log('--- 統合テスト（WebSocket） ---');
  const server = spawn('node', ['server.js'], { env: { ...process.env, PORT }, stdio: 'pipe', cwd: __dirname + '/..' });
  try {
    await sleep(900);

    // 1. ルーム作成・参加・開始
    const A = client(); await A.open;
    A.send({ type: 'create', name: 'そら' });
    const joinedA = await A.waitFor(m => m.type === 'joined');
    check('Aがルーム作成できた', !!joinedA.code, `code=${joinedA.code}`);
    check('Aは参加待ち状態（phase=waiting）', joinedA.state.phase === 'waiting');

    const B = client(); await B.open;
    B.send({ type: 'join', code: joinedA.code, name: 'ほし' });
    const joinedB = await B.waitFor(m => m.type === 'joined');
    check('Bが同じルームに参加できた', joinedB.code === joinedA.code);
    await A.waitFor(m => m.type === 'state' && m.state.phase === 'playing');
    check('両者揃って対戦開始', latestState(A).state.phase === 'playing');
    const stA0 = latestState(A).state;
    const first0 = stA0.isMyTurn ? stA0.me : stA0.foe;
    check('初期状態：両者HP20・先攻4枚/後攻5枚・先手は3コススタート',
      stA0.me.hp === 20 && stA0.foe.hp === 20 &&
      stA0.me.hand.length === (stA0.isMyTurn ? 4 : 5) && first0.energy === 3);
    const stB0 = latestState(B).state;
    check('先攻・後攻ランダム：両クライアントで firstPlayer が一致し、手番と一致する',
      (stA0.firstPlayer === 0 || stA0.firstPlayer === 1) &&
      stA0.firstPlayer === stB0.firstPlayer &&
      stA0.firstPlayer === (stA0.isMyTurn ? 0 : 1) && stB0.isMyTurn === !stA0.isMyTurn,
      `firstPlayer=${stA0.firstPlayer}`);

    // 2. 手札の秘匿性（通信越し）
    const bFoe = latestState(B).state.foe;
    const expectedKeys = ['name', 'hp', 'maxhp', 'energy', 'maxEnergy', 'handCount', 'deckCount', 'field', 'fieldCard']; // fieldCardは公開情報
    check('Bの受信データにAの手札情報が含まれていない',
      !('hand' in bFoe) &&
      JSON.stringify(Object.keys(bFoe).sort()) === JSON.stringify([...expectedKeys].sort()) &&
      !JSON.stringify(bFoe).includes('"hand"'));
    check('BにはAの手札枚数だけが見える', bFoe.handCount === stA0.me.hand.length);

    // 3. 手番でないプレイヤーの操作エラー（先攻はランダムなので、手番でない側を動的に選ぶ）
    const idle = latestState(A).state.isMyTurn ? B : A;
    idle.send({ type: 'play', handIndex: 0 });
    const err = await idle.waitFor(m => m.type === 'error');
    check('手番でないプレイヤーのカード使用はエラーになる', !!err.message, err.message);

    // 4. モンスターが場に出て、攻撃でリーダーHPが減るまで自動進行
    {
      let followerSeen = false;
      let leaderDamaged = false;
      const deadline = Date.now() + 45000;
      let steps = 0;
      while (Date.now() < deadline && steps < 600 && !(followerSeen && leaderDamaged)) {
        const sA = latestState(A).state, sB = latestState(B).state;
        if (!sA || sA.phase !== 'playing') break;
        if (sA.me.field.length || sA.foe.field.length) followerSeen = true;
        if (sA.me.hp < 20 || sA.foe.hp < 20) leaderDamaged = true;
        const cur = sA.pendingChoice ? { c: A, s: sA } : sB.pendingChoice ? { c: B, s: sB }
          : sA.isMyTurn ? { c: A, s: sA } : { c: B, s: sB };
        greedyAct(cur.c, cur.s);
        steps++;
        await sleep(70);
      }
      check('モンスターが場に出た', followerSeen);
      check('モンスターの攻撃でリーダーHPが減った', leaderDamaged);
      const sA = latestState(A).state, sB = latestState(B).state;
      check('両クライアントのHP表示が一致している', sA.me.hp === sB.foe.hp && sA.foe.hp === sB.me.hp);
    }

    // 5. 再接続
    {
      const bPlayerId = joinedB.playerId;
      B.ws.close();
      await sleep(300);
      const B2 = client(); await B2.open;
      B2.send({ type: 'reconnect', code: joinedA.code, playerId: bPlayerId });
      const re = await B2.waitFor(m => m.type === 'joined');
      check('切断後に同じ席へ再接続できた', re.seat === 1 && re.state.phase === 'playing');
      B2.ws.close();
    }
    A.ws.close(); B.ws.close();

    // 6. 降参で決着→再戦
    {
      const C = client(); await C.open;
      C.send({ type: 'create', name: 'C1' });
      const jC = await C.waitFor(m => m.type === 'joined');
      const D = client(); await D.open;
      D.send({ type: 'join', code: jC.code, name: 'C2' });
      await D.waitFor(m => m.type === 'joined');
      await C.waitFor(m => m.type === 'state' && m.state.phase === 'playing');
      D.send({ type: 'surrender' });
      const fin = await C.waitFor(m => m.type === 'state' && m.state.phase === 'over');
      check('降参で対戦終了・相手の勝ちになる', fin.state.winner === 0 && fin.state.winnerName === 'C1');
      const beforeIdx = D.inbox.length;
      C.send({ type: 'restart' });
      let re2 = null;
      for (let i = 0; i < 50 && !re2; i++) {
        await sleep(100);
        re2 = D.inbox.slice(beforeIdx).find(m => m.type === 'state' && m.state.phase === 'playing' && m.state.me.hp === 20 && m.state.turnCount <= 2);
      }
      check('決着後に再戦（restart）できる', !!re2);
      C.ws.close(); D.ws.close();
    }

    // 7. フル対戦の自動進行（どちらかのリーダーHPが0になるまで）
    {
      const E = client(); await E.open;
      E.send({ type: 'create', name: 'E1' });
      const jE = await E.waitFor(m => m.type === 'joined');
      const F = client(); await F.open;
      F.send({ type: 'join', code: jE.code, name: 'E2' });
      await F.waitFor(m => m.type === 'joined');
      let over = null;
      const deadline = Date.now() + 90000;
      let actions = 0;
      while (Date.now() < deadline && actions < 4000) {
        const sE = latestState(E).state, sF = latestState(F).state;
        if (sE && sE.phase === 'over') { over = sE; break; }
        if (!sE || sE.phase !== 'playing') { await sleep(100); continue; }
        const cur = sE.pendingChoice ? { c: E, s: sE } : sF.pendingChoice ? { c: F, s: sF } : sE.isMyTurn ? { c: E, s: sE } : { c: F, s: sF };
        greedyAct(cur.c, cur.s);
        actions++;
        await sleep(50);
      }
      check('1試合が最後まで進行して決着した', !!over, over ? `勝者=${over.winnerName} / ターン${over.turnNumber} / アクション${actions}` : '未決着');
      if (over) {
        const loserHp = over.winner === over.youAre ? over.foe.hp : over.me.hp;
        check('敗者のHPは0になっている', loserHp <= 0);
      }
      E.ws.close(); F.ws.close();
    }

    // 8. 待機画面まわりのルーム作成フロー（状態遷移）
    {
      const G = client(); await G.open;
      G.send({ type: 'create', name: 'ホスト' });
      const jG = await G.waitFor(m => m.type === 'joined');
      check('ルーム作成直後：phase=waiting で相手未参加（待機画面を出す状態）',
        jG.state.phase === 'waiting' && jG.state.foeJoined === false && jG.state.foe === null);
      const H = client(); await H.open;
      H.send({ type: 'join', code: jG.code, name: 'ゲスト' });
      await H.waitFor(m => m.type === 'joined');
      const after = await G.waitFor(m => m.type === 'state' && m.state.phase === 'playing');
      check('相手参加で対戦開始し待機状態が解ける（待機画面が閉じる状態）',
        after.state.phase === 'playing' && after.state.foeJoined === true && after.state.foe.name === 'ゲスト');
      G.ws.close(); H.ws.close();
    }

    // 9. カスタムデッキのオンライン持ち込み＋手札秘匿
    {
      const customCards = JSON.parse(JSON.stringify(game.CARDS)); delete customCards.slime_token;
      for (const id of Object.keys(customCards)) customCards[id].name = customCards[id].name + '改';
      const customDeck = ['slime', 'goblin', 'wolf', 'knight', 'fairy', 'skeleton', 'assassin', 'mage', 'treant', 'unicorn']
        .flatMap(id => [id, id, id]); // 10種×3枚=30枚
      const I = client(); await I.open;
      I.send({ type: 'create', name: 'カスタム使い', loadout: { cards: customCards, deck: customDeck } });
      const jI = await I.waitFor(m => m.type === 'joined');
      check('カスタム持ち込みでルーム作成できた', !!jI.code);
      check('ホストの状態に customDeck=true が返る', jI.state.me.customDeck === true);
      check('ホストの初期手札は編集後カード（名前が「改」で終わる）',
        jI.state.me.hand.length === 0, '対戦開始前に配らない'); // 開始後は下で確認
      const J = client(); await J.open;
      J.send({ type: 'join', code: jI.code, name: '標準使い' });
      const jJ = await J.waitFor(m => m.type === 'joined');
      check('標準側は customDeck=false のまま', jJ.state.me.customDeck === false);
      check('標準側の手札は標準カード名のまま', jJ.state.me.hand.every(c => !c.name.endsWith('改')));
      const jFoe = jJ.state.foe;
      check('カスタム対戦でも相手の手札は見えない（枚数のみ）',
        !('hand' in jFoe) && (jFoe.handCount === 4 || jFoe.handCount === 5) && !JSON.stringify(jFoe).includes('"hand"'));
      await I.waitFor(m => m.type === 'state' && m.state.phase === 'playing');
      const hostHand = latestState(I).state.me.hand;
      check('ホストの開始時手札は編集後カードだけ',
        hostHand.length >= 4 && hostHand.every(c => c.name.endsWith('改')),
        hostHand.map(c => c.name).join(','));
      check('相手の名前はカスタム使いとして見える', jFoe.name === 'カスタム使い');
      I.ws.close(); J.ws.close();
    }

    // 10. 不正な持ち込みはフォールバック＋本人へ通知
    {
      const K = client(); await K.open;
      K.send({ type: 'create', name: '不正ホスト', loadout: { cards: { wolf: { type: 'follower', name: 'x', cost: 1, atk: 1, hp: 1 } }, deck: ['wolf', 'wolf'] } });
      const jK = await K.waitFor(m => m.type === 'joined');
      const notice = await K.waitFor(m => m.type === 'notice');
      check('不正な持ち込み：標準デッキにフォールバックして本人に通知される',
        !!notice.message && notice.message.includes('標準デッキ'), notice.message || '');
      check('フォールバック後は customDeck=false で通常どおり開始できる', jK.state.me.customDeck === false);
      const L = client(); await L.open;
      L.send({ type: 'join', code: jK.code, name: '通常ゲスト', loadout: { cards: 'broken', deck: [] } });
      await L.waitFor(m => m.type === 'joined');
      const noticeL = await L.waitFor(m => m.type === 'notice');
      check('ゲスト側の不正な持ち込みもフォールバック＋通知される', !!noticeL.message);
      const stK = await K.waitFor(m => m.type === 'state' && m.state.phase === 'playing');
      check('フォールバック同士でも対戦は開始する', stK.state.phase === 'playing');
      K.ws.close(); L.ws.close();
    }

    // 11. 自作カード（新規作成カード）入りのデッキのオンライン持ち込み
    {
      const customCards = JSON.parse(JSON.stringify(game.CARDS)); delete customCards.slime_token;
      for (const id of Object.keys(customCards)) customCards[id].name = customCards[id].name + '改';
      customCards['custom_new1'] = { type: 'follower', name: 'シン・モンスター', icon: '🦖', color: '#225577', cost: 2, atk: 2, hp: 2, text: '自作カード。' };
      const customDeck = game.DECK_LIST.slice();
      customDeck[0] = 'custom_new1'; customDeck[1] = 'custom_new1'; customDeck[2] = 'custom_new1'; // slime×3 → 自作×3
      const M = client(); await M.open;
      M.send({ type: 'create', name: '作成者', loadout: { cards: customCards, deck: customDeck } });
      const jM = await M.waitFor(m => m.type === 'joined');
      check('自作カード入りデッキでルーム作成できた（customDeck=true）', jM.state.me.customDeck === true);
      check('ホストの手札は開始時に配られる',
        jM.state.me.hand.length === 0);
      const N = client(); await N.open;
      N.send({ type: 'join', code: jM.code, name: '相手' });
      const jN = await N.waitFor(m => m.type === 'joined');
      check('自作カード入りでも対戦が開始する', jN.state.phase === 'playing');
      check('自作カード入りでも相手の手札は見えない（枚数のみ）',
        !('hand' in jN.state.foe) && (jN.state.foe.handCount === 4 || jN.state.foe.handCount === 5));
      await M.waitFor(m => m.type === 'state' && m.state.phase === 'playing');
      const hostHand2 = latestState(M).state.me.hand;
      check('ホストの手札は自作セットのカードだけ（改名カードか自作カード）',
        hostHand2.length >= 4 && hostHand2.every(c => c.name.endsWith('改') || c.name === 'シン・モンスター'),
        hostHand2.map(c => c.name).join(','));
      M.ws.close(); N.ws.close();
    }

    // 12. 付与カード入りのデッキのオンライン持ち込み＋対象なし使用
    {
      const cards = {};
      for (let i = 0; i < 10; i++) {
        cards[`gspell${i}`] = { type: 'spell', name: `付与スペル${i}`, icon: '🎁', color: '#336699', cost: 1, fx: { grantLastwords: { draw: 1 } }, text: '' };
      }
      const deck = Object.keys(cards).flatMap(id => [id, id, id]); // 10種×3枚=30枚
      const O = client(); await O.open;
      O.send({ type: 'create', name: '付与ホスト', loadout: { cards, deck } });
      const jO = await O.waitFor(m => m.type === 'joined');
      check('付与：付与カード入りの持ち込みがオンラインで採用される（customDeck=true）',
        jO.state.me.customDeck === true);
      const P = client(); await P.open;
      P.send({ type: 'join', code: jO.code, name: 'ゲスト' });
      await P.waitFor(m => m.type === 'joined');
      await O.waitFor(m => m.type === 'state' && m.state.phase === 'playing');
      const oHand = latestState(O).state.me.hand;
      check('付与：手札の付与スペルが対象（own）・対象任意で届く',
        oHand.length >= 4 && oHand.every(c => c.needsTarget === 'own' && c.targetOptional === true),
        JSON.stringify(oHand[0] || {}));
      let sO = latestState(O).state;
      if (!sO.isMyTurn) {
        P.send({ type: 'end' });
        sO = (await O.waitFor(m => m.type === 'state' && m.state.isMyTurn)).state;
      }
      const handBefore = sO.me.hand.length;
      const errBefore = O.inbox.filter(m => m.type === 'error').length;
      O.send({ type: 'play', handIndex: 0 }); // 対象を選ばずに付与スペルを使う
      await sleep(300);
      const sO2 = latestState(O).state;
      check('付与：オンラインでも対象なしで付与スペルが使える（エラーにならない）',
        O.inbox.filter(m => m.type === 'error').length === errBefore && sO2.me.hand.length === handBefore - 1,
        `手札${handBefore}→${sO2.me.hand.length}`);
      O.ws.close(); P.ws.close();
    }
  } catch (e) {
    check('統合テスト完了まで到達', false, e.message);
  } finally {
    server.kill();
  }
}

(async () => {
  unitTests();
  await integrationTests();
  console.log(`\n合計: ${passes + failures}件 / 合格 ${passes} / 失敗 ${failures}`);
  console.log(failures === 0 ? '🎉 全テスト合格' : `⚠️ ${failures}件の失敗`);
  process.exit(failures === 0 ? 0 : 1);
})();
