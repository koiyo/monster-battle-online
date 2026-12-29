// モンスターバトル ゲームロジック（サーバー審判方式）
// シャドウバース風：フォロワー（モンスター）を場に出して戦わせ、相手リーダーのHPを0にする。
// カードバトル オンライン版（cardbattle-online）の基盤を流用し、ルールを差し替えたもの。
// - 状態はサーバーが一元管理し、クライアントには viewFor() で
//   「そのプレイヤーが見てよい情報」だけを渡す（相手の手札は枚数のみ、場は公開情報）。
// - カード編集対応：各プレイヤーは自分の編集カードセット＋自作デッキ（30枚）を持ち込める。
//   持ち込みデータは resolveLoadout() で検証・サニタイズし、不正・不成立なら標準に
//   フォールバックする（fallback: true を返し、呼び出し側が本人へ通知する）。
//   フォロワー／スペルの定義参照は「そのカードの持ち主のセット」から引く。
//
// ルール要点:
// - リーダーHP 20。手札4枚スタート、デッキ30枚。
// - エネルギー（PP相当）はターン開始時に最大値+1（上限10）＆全回復。初手の上限は1から。
// - ターン開始時に1ドロー（先攻の1ターン目のみなし）。手札上限9枚。
// - フォロワーは場に最大5体。出してすぐは攻撃できない（召喚酔い）。「疾走」は即攻撃可。
// - フォロワーはターンに1回、相手フォロワーか相手リーダーを攻撃できる。
//   フォロワー同士は攻撃力分を同時に与え合う。体力0以下で破壊され捨て札（墓地）へ。
// - 「守護」がいる間、相手はリーダーや他フォロワーを攻撃できない。
// - ファンファーレ（場に出たとき）／ラストワード（破壊されたとき）効果あり。進化はなし。
// - 山札切れは捨て札を再シャッフル。それも無ければ引くたび1ダメージ。
// - 両者同時にHP0になった場合は手番プレイヤーの勝ち。

// ===== カード定義（標準セット） =====
// follower: { type:'follower', cost, atk, hp, ward?, rush?, fanfare?, lastwords? }
// spell:    { type:'spell', cost, fx, needsTarget?: 'foe' | 'own' }
// fx（共通の効果語彙）: 1つの効果オブジェクトに複数のキーを同時に持てる（複数効果）。
//   dmgLeader n … 相手リーダーに n ダメージ
//   healLeader n … 自分リーダーを n 回復
//   draw n … n 枚ドロー
//   dmgAllFoe n … 相手フォロワー全体に n ダメージ
//   summon n … ミニスライムを n 体出す（数値＝出る数。場に空きがある分だけ。
//               旧データの 'slime_token' 文字列は 1 体として読み替える＝後方互換）
//   grantLastwords fx … 対象の自分のフォロワー1体に、ラストワード効果 fx を付与する
//               （ファンファーレ／スペル専用・対象は任意：選ばなければ付与しない。
//                付与された効果は、そのフォロワーが場を離れるまで有効で、
//                破壊されたときにラストワードとして発動する）
//   dmgTarget n … 対象の相手フォロワーに n ダメージ（スペル専用・要ターゲット）
//   destroyTarget true … 対象の相手フォロワーを破壊（スペル専用・要ターゲット）
//   buffTarget [a,h] … 対象の自分のフォロワーを +a/+h（スペル専用・要ターゲット）
// 数値効果はマイナスも可（意味は符号で反転する）:
//   dmgLeader/dmgTarget/dmgAllFoe のマイナスは回復（最大HP・最大体力を超えない）、
//   healLeader のマイナスは自分リーダーへのダメージ、
//   draw のマイナスは手札をランダムに捨てる、
//   buffTarget のマイナスは弱体化（攻撃力は0未満にならない。体力を0以下にすれば破壊される）。
const CARDS = {
  // --- フォロワー（13種） ---
  slime:    { type: 'follower', name: 'スライム', icon: '🟢', color: '#58a05c', cost: 1, atk: 1, hp: 2, text: 'ぷにぷにした体。' },
  goblin:   { type: 'follower', name: 'ゴブリン', icon: '👺', color: '#7a9e43', cost: 1, atk: 2, hp: 1, text: '攻撃的だが打たれ弱い。' },
  wolf:     { type: 'follower', name: 'オオカミ', icon: '🐺', color: '#6b7f8e', cost: 2, atk: 3, hp: 2, text: '群れを離れた一匹狼。' },
  knight:   { type: 'follower', name: 'ガードナイト', icon: '🛡️', color: '#4a6fa5', cost: 2, atk: 2, hp: 3, ward: true, text: '守護：相手はこのフォロワーを攻撃しなければならない。' },
  fairy:    { type: 'follower', name: 'フェアリー', icon: '🧚', color: '#c77dbb', cost: 2, atk: 1, hp: 1, fanfare: { draw: 1 }, text: 'ファンファーレ：カードを1枚引く。' },
  skeleton: { type: 'follower', name: 'スケルトン', icon: '💀', color: '#8f8f8f', cost: 2, atk: 2, hp: 1, lastwords: { dmgLeader: 1 }, text: 'ラストワード：相手リーダーに1ダメージ。' },
  assassin: { type: 'follower', name: 'アサシン', icon: '🗡️', color: '#5b4a8a', cost: 3, atk: 3, hp: 1, rush: true, text: '疾走：出したターンから攻撃できる。' },
  mage:     { type: 'follower', name: 'メイジ', icon: '🔮', color: '#7a4a9e', cost: 3, atk: 2, hp: 2, fanfare: { dmgLeader: 2 }, text: 'ファンファーレ：相手リーダーに2ダメージ。' },
  treant:   { type: 'follower', name: 'トレント', icon: '🌳', color: '#4e7a3a', cost: 3, atk: 2, hp: 4, lastwords: { summon: 1 }, text: 'ラストワード：ミニスライム1体を出す。' },
  unicorn:  { type: 'follower', name: 'ユニコーン', icon: '🦄', color: '#d8a7c3', cost: 4, atk: 3, hp: 3, fanfare: { healLeader: 3 }, text: 'ファンファーレ：リーダーを3回復。' },
  golem:    { type: 'follower', name: 'ゴーレム', icon: '🗿', color: '#8a6d3b', cost: 4, atk: 3, hp: 5, ward: true, text: '守護：相手はこのフォロワーを攻撃しなければならない。' },
  phoenix:  { type: 'follower', name: 'フェニックス', icon: '🔥', color: '#d84a1f', cost: 5, atk: 4, hp: 3, lastwords: { dmgLeader: 2 }, text: 'ラストワード：相手リーダーに2ダメージ。' },
  dragon:   { type: 'follower', name: 'ドラゴン', icon: '🐉', color: '#b03a2e', cost: 6, atk: 5, hp: 5, fanfare: { dmgAllFoe: 2 }, text: 'ファンファーレ：相手フォロワー全体に2ダメージ。' },
  // トークン（デッキには入らない。トレントのラストワードで生まれる。編集不可で常に標準定義）
  slime_token: { type: 'follower', name: 'ミニスライム', icon: '🟢', color: '#58a05c', cost: 1, atk: 1, hp: 1, text: 'トレントから生まれた小さなスライム。' },
  // --- スペル（6種） ---
  fireball:  { type: 'spell', name: 'ファイアボール', icon: '🔥', color: '#d84a1f', cost: 2, needsTarget: 'foe', fx: { dmgTarget: 3 }, text: '相手フォロワー1体に3ダメージ。' },
  smite:     { type: 'spell', name: 'スマイト', icon: '⚡', color: '#c98f06', cost: 3, fx: { dmgLeader: 4 }, text: '相手リーダーに4ダメージ。' },
  heal:      { type: 'spell', name: 'ヒール', icon: '✨', color: '#b8860b', cost: 2, fx: { healLeader: 4 }, text: 'リーダーを4回復。' },
  powerup:   { type: 'spell', name: 'パワーアップ', icon: '💪', color: '#2478a6', cost: 1, needsTarget: 'own', fx: { buffTarget: [2, 2] }, text: '自分のフォロワー1体を+2/+2する。' },
  execution: { type: 'spell', name: '必殺の一撃', icon: '☠️', color: '#444444', cost: 4, needsTarget: 'foe', fx: { destroyTarget: true }, text: '相手フォロワー1体を破壊する。' },
  meteor:    { type: 'spell', name: 'メテオ', icon: '☄️', color: '#a0522d', cost: 5, fx: { dmgAllFoe: 3 }, text: '相手フォロワー全体に3ダメージ。' },
};

const TOKEN_ID = 'slime_token';

// デッキ構成（30枚）: フォロワー23枚＋スペル7枚
const DECK_LIST = [
  'slime', 'slime', 'slime', 'goblin', 'goblin',
  'wolf', 'wolf', 'wolf', 'knight', 'knight',
  'fairy', 'fairy', 'skeleton', 'skeleton', 'assassin', 'assassin',
  'mage', 'treant', 'unicorn', 'golem', 'golem', 'phoenix', 'dragon',
  'fireball', 'fireball', 'meteor', 'smite', 'heal', 'powerup', 'execution',
];

const DECK_SIZE = 30;   // デッキは30枚ちょうど
const MAX_COPIES = 3;   // 同じカードは最大3枚まで

// ===== カードセット＋デッキの検証・サニタイズ =====
// 持ち込まれた編集データはそのまま信用せず、以下の方針で検証する
// （cardbattle-online の sanitizeCardSet と同じ考え方）。
// - カードIDは [a-zA-Z0-9_-]{1,64} のみ許可。カード種数は最大64種。
// - 名前は24文字まで（空は不可）、アイコンは1文字、色は #RRGGBB 形式のみ、説明は80文字まで。
// - コスト0〜10、フォロワーの攻撃0〜15／体力1〜20、
//   効果数値はマイナスも許可し、既存の上限と対称な範囲に丸める：
//   dmgLeader/healLeader/dmgAllFoe −10〜10、draw −3〜3、dmgTarget −15〜15、
//   buffTarget は各 −10〜10。0 の効果キーは落とす。destroyTarget は true のみ。
//   summon は「出るミニスライムの数」1〜5（旧形式の 'slime_token' 文字列は1に読み替える）。
//   grantLastwords は内側の効果をフォロワー用ルールで再帰的に検証する（入れ子の付与は不可）。
//   付与はファンファーレ／スペルでのみ許可し、ラストワード内では落とす
//   （破壊時にその場で対象を選ぶことはできないため）。
// - スペルに相手対象の効果（dmgTarget/destroyTarget）と自分のフォロワー対象の効果
//   （buffTarget）が混在する場合は、相手対象を優先し buffTarget を落とす（対象は1つだけ）。
// - スペルの対象要否（needsTarget）は効果からサーバー側で決め直す（送信値は信用しない）。
// - トークン（slime_token）は編集不可で、常に標準定義をセットへ強制的に含める。
// - デッキは30枚ちょうど・同名最大3枚・セットに存在するカードのみ（トークンは不可）。
const MAX_CARD_KINDS = 256; // 謎メンツプリセット（約144種）＋標準・自作を同時保持できる上限
const ID_PATTERN = /^[a-zA-Z0-9_-]{1,64}$/;

function clampInt(v, min, max, fb) {
  const n = parseInt(v, 10);
  if (Number.isNaN(n)) return fb || 0;
  return Math.max(min, Math.min(max, n));
}

// 効果オブジェクトの検証。kind: 'follower'（ファンファーレ／ラストワード用）| 'spell'
// allowGrant: 付与（grantLastwords）を許可するか。ファンファーレ／スペルでは true、
// ラストワードと付与の内側では false（対象選択ができない場面では付与は使えない）。
// 許可されたキーだけを残し、数値は上限と対称な範囲（マイナス可）に丸める。
// 複数の効果キーを同時に保持できる。使えるキーが無ければ null。
// 拡張効果（謎メンツカード対応）の検証テーブル
const FX_NUM = { // 数値効果: キー -> 絶対値の上限
  dmgLeader: 10, healLeader: 10, draw: 5, dmgAllFoe: 10, healAllOwn: 10,
  gainEnergy: 10, gainMaxEnergy: 5, loseMaxEnergy: 5, millFoe: 10, millSelf: 10,
  drawFoe: 3, healSelf: 10, destroyRandomFoe: 5, destroyOwnRandom: 5,
  bounceRandomFoe: 5, bounceOwnRandom: 5, tapRandomFoe: 5,
  setHpAll: 20, setHpOwnAll: 20, setHpRandomFoe: 20,
};
const FX_BOOL = ['destroyAllFoe', 'destroyAllOther', 'bounceAllFoe', 'bounceAll',
  'bounceOwnAllOther', 'tapAllFoe', 'readyAllOwn', 'rushAllOwn', 'shieldLeader',
  'discardAllHand', 'readySelf', 'destroyAttacker'];
const FX_ARR = { // 配列効果: キー -> 各要素の絶対値上限
  dmgRandomFoe: [15, 5], dmgRandomAll: [15, 5], dmgRandomOwn: [15, 5],
  buffAllOwn: [10, 10], buffAllFoe: [10, 10], buffAllOwnTemp: [10, 10],
  buffRandomOwn: [10, 10, 5], buffRandomFoe: [10, 10, 5],
  buffSelf: [10, 10], buffSelfTemp: [10, 10], loot: [5, 5],
  debuffAttacker: [10, 10], debuffCombatTarget: [10, 10],
};
function sanitizeFx(raw, kind, allowGrant, depth) {
  depth = depth || 0;
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null;
  const fx = {};
  for (const k of Object.keys(FX_NUM)) {
    const v = clampInt(raw[k], -FX_NUM[k], FX_NUM[k], 0);
    if (v) fx[k] = v;
  }
  for (const k of FX_BOOL) if (raw[k] === true) fx[k] = true;
  for (const k of Object.keys(FX_ARR)) {
    if (!Array.isArray(raw[k])) continue;
    const arr = FX_ARR[k].map((lim, i) => clampInt(raw[k][i], i === 2 ? 0 : -lim, lim, 0));
    if (arr.some(v => v !== 0)) fx[k] = arr;
  }
  // summon: 数値＝出るミニスライムの数（1〜5）。旧形式 'slime_token' は1体に読み替える。
  if (raw.summon === TOKEN_ID) fx.summon = 1;
  else if (typeof raw.summon === 'number' ||
           (typeof raw.summon === 'string' && /^-?\d+$/.test(raw.summon.trim()))) {
    const n = clampInt(raw.summon, 0, 5, 0); if (n > 0) fx.summon = n;
  }
  // summonDefs / addToHand / addToDeck: 埋め込みカード定義（トークン召喚・カード生成）。
  // 再帰の深さは2まで（生成カードがさらに生成する連鎖を制限する）。
  if (depth < 2) {
    for (const k of ['summonDefs', 'addToHand', 'addToDeck']) {
      if (!Array.isArray(raw[k])) continue;
      const list = [];
      for (const e of raw[k].slice(0, 3)) {
        if (!e || typeof e !== 'object') continue;
        const def = sanitizeCard(e.def, null, depth + 1);
        if (!def) continue;
        if (k === 'summonDefs' && def.type !== 'follower') continue;
        list.push({ def, count: clampInt(e.count, 1, 5, 1) });
      }
      if (list.length) fx[k] = list;
    }
  }
  if (allowGrant && raw.grantLastwords) {
    const inner = sanitizeFx(raw.grantLastwords, 'follower', false, depth + 1);
    if (inner) fx.grantLastwords = inner;
  }
  if (kind === 'spell') {
    const dmgTarget = clampInt(raw.dmgTarget, -15, 15, 0); if (dmgTarget) fx.dmgTarget = dmgTarget;
    if (raw.destroyTarget === true) fx.destroyTarget = true;
    if (raw.bounceTarget === true) fx.bounceTarget = true;
    if (raw.tapTarget === true) fx.tapTarget = true;
    const setHpTarget = clampInt(raw.setHpTarget, 0, 20, 0); if (setHpTarget) fx.setHpTarget = setHpTarget;
    for (const k of ['buffTarget', 'buffTargetTemp', 'debuffTarget']) {
      if (!Array.isArray(raw[k])) continue;
      const b = [clampInt(raw[k][0], -10, 10, 0), clampInt(raw[k][1], -10, 10, 0)];
      if (b[0] !== 0 || b[1] !== 0) fx[k] = b;
    }
    // 相手対象の効果と自軍対象の効果（強化・付与）が混在したら、相手対象を優先して落とす
    if ((fx.dmgTarget || fx.destroyTarget || fx.debuffTarget || fx.setHpTarget || fx.tapTarget) && fx.buffTarget) delete fx.buffTarget;
    if ((fx.dmgTarget || fx.destroyTarget || fx.debuffTarget || fx.setHpTarget || fx.tapTarget) && fx.buffTargetTemp) delete fx.buffTargetTemp;
    if ((fx.dmgTarget || fx.destroyTarget || fx.debuffTarget || fx.setHpTarget || fx.tapTarget) && fx.grantLastwords) delete fx.grantLastwords;
  }
  return Object.keys(fx).length ? fx : null;
}

// 効果オブジェクトを日本語の説明文（文字列の配列）に変換する。
// クライアントのツールチップ表示用。マイナス値は意味が反転した文にする。
function describeFx(fx) {
  if (!fx) return [];
  const out = [];
  const sgn = (n) => (n > 0 ? `+${n}` : `${n}`);
  const pair = (a) => `${sgn(a[0])}/${sgn(a[1])}`;
  if (fx.dmgLeader) out.push(fx.dmgLeader > 0 ? `相手リーダーに${fx.dmgLeader}ダメージ` : `相手リーダーを${-fx.dmgLeader}回復`);
  if (fx.healLeader) out.push(fx.healLeader > 0 ? `自分リーダーを${fx.healLeader}回復` : `自分リーダーに${-fx.healLeader}ダメージ`);
  if (fx.draw) out.push(fx.draw > 0 ? `カードを${fx.draw}枚引く` : `手札を${-fx.draw}枚捨てる`);
  if (fx.drawFoe) out.push(`相手はカードを${fx.drawFoe}枚引く`);
  if (fx.loot) out.push(`カードを${fx.loot[0]}枚引き、手札を${fx.loot[1]}枚捨てる`);
  if (fx.discardAllHand) out.push('手札をすべて捨てる');
  if (fx.dmgAllFoe) out.push(fx.dmgAllFoe > 0 ? `相手フォロワー全体に${fx.dmgAllFoe}ダメージ` : `相手フォロワー全体を${-fx.dmgAllFoe}回復`);
  if (fx.healAllOwn) out.push(`自分のフォロワー全体を${fx.healAllOwn}回復`);
  if (fx.healSelf) out.push(`このフォロワーを${fx.healSelf}回復`);
  if (fx.dmgRandomFoe) out.push(`相手フォロワーにランダムに${fx.dmgRandomFoe[0]}ダメージを${fx.dmgRandomFoe[1]}回`);
  if (fx.dmgRandomAll) out.push(`場のフォロワーにランダムに${fx.dmgRandomAll[0]}ダメージを${fx.dmgRandomAll[1]}回`);
  if (fx.dmgRandomOwn) out.push(`自分のフォロワーにランダムに${fx.dmgRandomOwn[0]}ダメージを${fx.dmgRandomOwn[1]}回`);
  if (fx.destroyAllFoe) out.push('相手フォロワー全体を破壊');
  if (fx.destroyAllOther) out.push('このフォロワー以外のフォロワーすべてを破壊');
  if (fx.destroyRandomFoe) out.push(`相手フォロワー${fx.destroyRandomFoe}体をランダムに破壊`);
  if (fx.destroyOwnRandom) out.push(`自分のフォロワー${fx.destroyOwnRandom}体をランダムに破壊`);
  if (fx.destroyAttacker) out.push('攻撃してきたフォロワーを破壊');
  if (fx.bounceAll) out.push('場のフォロワーすべてを持ち主の手札に戻す');
  if (fx.bounceAllFoe) out.push('相手フォロワー全体を手札に戻す');
  if (fx.bounceOwnAllOther) out.push('自分の他のフォロワーすべてを手札に戻す');
  if (fx.bounceRandomFoe) out.push(`相手フォロワー${fx.bounceRandomFoe}体をランダムに手札に戻す`);
  if (fx.bounceOwnRandom) out.push(`自分のフォロワー${fx.bounceOwnRandom}体をランダムに手札に戻す`);
  if (fx.buffAllOwn) out.push(`自分のフォロワー全体を${pair(fx.buffAllOwn)}`);
  if (fx.buffAllOwnTemp) out.push(`このターン、自分のフォロワー全体を${pair(fx.buffAllOwnTemp)}`);
  if (fx.buffAllFoe) out.push(`相手フォロワー全体を${pair(fx.buffAllFoe)}`);
  if (fx.buffRandomOwn) out.push(`自分のフォロワーをランダムに${pair(fx.buffRandomOwn)}を${fx.buffRandomOwn[2] || 1}回`);
  if (fx.buffRandomFoe) out.push(`相手フォロワーをランダムに${pair(fx.buffRandomFoe)}を${fx.buffRandomFoe[2] || 1}回`);
  if (fx.buffSelf) out.push(`このフォロワーを${pair(fx.buffSelf)}`);
  if (fx.buffSelfTemp) out.push(`このターン、このフォロワーを${pair(fx.buffSelfTemp)}`);
  if (fx.debuffAttacker) out.push(`攻撃してきたフォロワーを${pair(fx.debuffAttacker)}`);
  if (fx.debuffCombatTarget) out.push(`戦闘相手を${pair(fx.debuffCombatTarget)}`);
  if (fx.setHpAll) out.push(`場のフォロワーすべての体力を${fx.setHpAll}にする`);
  if (fx.setHpOwnAll) out.push(`自分のフォロワーすべての体力を${fx.setHpOwnAll}にする`);
  if (fx.setHpRandomFoe) out.push(`相手フォロワー1体の体力をランダムに${fx.setHpRandomFoe}にする`);
  if (fx.tapAllFoe) out.push('相手フォロワー全体をタップ（次のターン攻撃できない）');
  if (fx.tapRandomFoe) out.push(`相手フォロワー${fx.tapRandomFoe}体をランダムにタップ`);
  if (fx.readyAllOwn) out.push('自分のフォロワーすべてがすぐ攻撃できるようになる');
  if (fx.rushAllOwn) out.push('自分のフォロワーすべてに疾走を付与');
  if (fx.readySelf) out.push('このフォロワーをアンタップ');
  if (fx.shieldLeader) out.push('次の相手ターン、自分のリーダーはダメージを受けない');
  if (fx.gainEnergy) out.push(`エネルギーを${fx.gainEnergy}回復`);
  if (fx.gainMaxEnergy) out.push(`エネルギーの最大値を${fx.gainMaxEnergy}増やす`);
  if (fx.loseMaxEnergy) out.push(`エネルギーの最大値を${fx.loseMaxEnergy}減らす`);
  if (fx.millFoe) out.push(`相手の山札を${fx.millFoe}枚墓地へ送る`);
  if (fx.millSelf) out.push(`自分の山札を${fx.millSelf}枚墓地へ送る`);
  if (fx.summon) out.push(`ミニスライムを${fx.summon}体出す`);
  if (fx.summonDefs) for (const e of fx.summonDefs) out.push(`「${e.def.name}」を${e.count}体出す`);
  if (fx.addToHand) for (const e of fx.addToHand) out.push(`「${e.def.name}」を${e.count}枚手札に加える`);
  if (fx.addToDeck) for (const e of fx.addToDeck) out.push(`「${e.def.name}」を${e.count}枚山札に加える`);
  if (fx.grantLastwords) out.push(`自分のフォロワー1体に「ラストワード：${describeFx(fx.grantLastwords).join('、')}」を付与`);
  if (fx.dmgTarget) out.push(fx.dmgTarget > 0 ? `対象の相手フォロワーに${fx.dmgTarget}ダメージ` : `対象の相手フォロワーを${-fx.dmgTarget}回復`);
  if (fx.destroyTarget) out.push('対象の相手フォロワーを破壊');
  if (fx.bounceTarget) out.push('対象のフォロワーを手札に戻す');
  if (fx.tapTarget) out.push('対象の相手フォロワーをタップ');
  if (fx.setHpTarget) out.push(`対象の相手フォロワーの体力を${fx.setHpTarget}にする`);
  if (fx.debuffTarget) out.push(`対象の相手フォロワーを${pair(fx.debuffTarget)}`);
  if (fx.buffTarget) out.push(`対象の自分のフォロワーを${pair(fx.buffTarget)}`);
  if (fx.buffTargetTemp) out.push(`このターン、対象の自分のフォロワーを${pair(fx.buffTargetTemp)}`);
  return out;
}

// カード定義全体の効果説明（ツールチップ用）。守護・疾走・各種トリガーも含む。
function describeCard(def) {
  if (!def) return [];
  const out = [];
  if (def.attr) out.push(`${def.attr}属性`);
  if (def.type === 'follower') {
    if (def.ward) out.push('守護：相手はこのフォロワーを攻撃しなければならない');
    if (def.rush) out.push('疾走：出したターンから攻撃できる');
    if (def.rushVsFollower) out.push('出したターンからフォロワーに攻撃できる');
    if (def.unblockable) out.push('守護を無視して攻撃できる');
    if (def.cantAttackLeader) out.push('リーダーを攻撃できない');
    if (def.cantAttackFollower) out.push('フォロワーを攻撃できない');
    if (def.combatImmune) out.push('戦闘では破壊されない');
    if (def.doubleAttack) out.push('1ターンに2回攻撃できる');
    if (def.returnEndTurn) out.push('ターン終了時に手札に戻る');
    if (def.revive) out.push(`破壊されるとき体力${def.reviveHp || 1}で踏みとどまる（${def.revive}回まで）`);
    for (const t of describeFx(def.fanfare)) out.push(`ファンファーレ：${t}`);
    for (const t of describeFx(def.lastwords)) out.push(`ラストワード：${t}`);
    for (const t of describeFx(def.onAttack)) out.push(`攻撃時：${t}`);
    for (const t of describeFx(def.onAllyAttack)) out.push(`自分のフォロワーの攻撃時：${t}`);
    for (const t of describeFx(def.onBlock)) out.push(`防御時：${t}`);
    for (const t of describeFx(def.onCombatWin)) out.push(`戦闘勝利時：${t}`);
    for (const t of describeFx(def.onTurnStart)) out.push(`自分のターン開始時：${t}`);
    for (const t of describeFx(def.onTurnEnd)) out.push(`自分のターン終了時：${t}`);
  } else {
    out.push(...describeFx(def.fx));
  }
  return out;
}

// 絵文字を書記素（見た目1文字）単位で先頭1つだけ取り出す。
// [...str][0] だと 🛡️ の異体字セレクタ（U+FE0F）が落ちてしまうため Intl.Segmenter を使う。
const graphemeSeg = (typeof Intl !== 'undefined' && Intl.Segmenter)
  ? new Intl.Segmenter('ja', { granularity: 'grapheme' }) : null;
function firstGrapheme(s) {
  if (!s) return '';
  if (graphemeSeg) {
    for (const part of graphemeSeg.segment(s)) return part.segment;
    return '';
  }
  return [...s][0] || '';
}

const ATTRS = ['赤', '青', '黄', '緑', '黒', '桃', '白'];
const FOLLOWER_FLAGS = ['ward', 'rush', 'rushVsFollower', 'unblockable',
  'cantAttackLeader', 'cantAttackFollower', 'combatImmune', 'doubleAttack', 'returnEndTurn'];
const TRIGGER_KEYS = ['onAttack', 'onAllyAttack', 'onBlock', 'onCombatWin', 'onTurnStart', 'onTurnEnd'];

function sanitizeCard(raw, id, depth) {
  depth = depth || 0;
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null;
  const std = id ? CARDS[id] : null;
  const type = (raw.type === 'follower' || raw.type === 'spell') ? raw.type
    : (std ? std.type : null);
  if (!type) return null;
  const name = typeof raw.name === 'string' ? raw.name.slice(0, 24).trim() : '';
  if (!name) return null;
  let icon = '';
  if (typeof raw.icon === 'string' && raw.icon.trim()) icon = firstGrapheme(raw.icon.trim());
  if (!icon) icon = std ? std.icon : firstGrapheme(name);
  const color = (typeof raw.color === 'string' && /^#[0-9a-fA-F]{6}$/.test(raw.color))
    ? raw.color : (std ? std.color : '#777777');
  const text = typeof raw.text === 'string' ? raw.text.slice(0, 160) : '';
  const cost = clampInt(raw.cost, 0, 20, std ? std.cost : 2);
  const attr = ATTRS.includes(raw.attr) ? raw.attr : null;
  if (type === 'follower') {
    const def = {
      type, name, icon, color, cost,
      atk: clampInt(raw.atk, 0, 15, std && std.type === 'follower' ? std.atk : 1),
      hp: clampInt(raw.hp, 1, 20, std && std.type === 'follower' ? std.hp : 1),
      text,
    };
    if (attr) def.attr = attr;
    for (const k of FOLLOWER_FLAGS) if (raw[k] === true) def[k] = true;
    const revive = clampInt(raw.revive, 0, 3, 0);
    if (revive) { def.revive = revive; def.reviveHp = clampInt(raw.reviveHp, 1, 20, 1); }
    const fanfare = sanitizeFx(raw.fanfare, 'follower', true, depth); if (fanfare) def.fanfare = fanfare;
    const lastwords = sanitizeFx(raw.lastwords, 'follower', false, depth); if (lastwords) def.lastwords = lastwords;
    for (const k of TRIGGER_KEYS) {
      const fx = sanitizeFx(raw[k], 'follower', false, depth);
      if (fx) def[k] = fx;
    }
    // ファンファーレに付与があれば、出すときに対象（自分のフォロワー）を選ぶ
    if (fanfare && fanfare.grantLastwords) def.needsTarget = 'own';
    return def;
  }
  // スペル
  const fx = sanitizeFx(raw.fx, 'spell', true, depth) || {};
  const def = { type, name, icon, color, cost, fx, text };
  if (attr) def.attr = attr;
  // 対象要否は効果から決め直す
  if (fx.dmgTarget || fx.destroyTarget || fx.debuffTarget || fx.setHpTarget || fx.tapTarget) def.needsTarget = 'foe';
  else if (fx.bounceTarget) def.needsTarget = 'any';
  else if (fx.buffTarget || fx.buffTargetTemp || fx.grantLastwords) def.needsTarget = 'own';
  return def;
}

// カードセット全体（id → 定義のマップ）を検証する。使える形にならなければ null。
// トークンは常に標準定義で含める。
function sanitizeCardSet(rawCards) {
  if (!rawCards || typeof rawCards !== 'object' || Array.isArray(rawCards)) return null;
  const clean = {};
  let idx = 0;
  for (const rawId of Object.keys(rawCards)) {
    if (Object.keys(clean).length >= MAX_CARD_KINDS) break;
    if (rawId === TOKEN_ID) continue; // トークンは編集不可（後で標準を入れる）
    const card = sanitizeCard(rawCards[rawId], rawId);
    if (!card) continue;
    let id = ID_PATTERN.test(rawId) ? rawId : `custom_${idx++}`;
    if (clean[id]) id = `${id}_${idx++}`;
    clean[id] = card;
  }
  if (Object.keys(clean).length === 0) return null;
  clean[TOKEN_ID] = { ...CARDS[TOKEN_ID] };
  return clean;
}

// デッキ（defId の配列）を検証する。30枚ちょうど・同名最大3枚・
// セットに存在するカードのみ（トークン不可）。成立しなければ null。
function validateDeck(cards, rawDeck) {
  if (!cards || !Array.isArray(rawDeck)) return null;
  if (rawDeck.length !== DECK_SIZE) return null;
  const counts = {};
  for (const id of rawDeck) {
    if (typeof id !== 'string' || id === TOKEN_ID || !cards[id]) return null;
    counts[id] = (counts[id] || 0) + 1;
    if (counts[id] > MAX_COPIES) return null;
  }
  return rawDeck.slice();
}

function sameFx(a, b) {
  const fa = a || {}, fb = b || {};
  const ka = Object.keys(fa), kb = Object.keys(fb);
  if (ka.length !== kb.length) return false;
  return ka.every(k => JSON.stringify(fa[k]) === JSON.stringify(fb[k]));
}

function sameCard(a, b) {
  if (!a || !b) return false;
  if (a.type !== b.type || a.name !== b.name || a.icon !== b.icon || a.color !== b.color ||
      a.cost !== b.cost || a.text !== b.text || (a.attr || null) !== (b.attr || null)) return false;
  if ((a.needsTarget || null) !== (b.needsTarget || null)) return false;
  if (a.type === 'follower') {
    if (a.atk !== b.atk || a.hp !== b.hp) return false;
    for (const k of FOLLOWER_FLAGS) if (!!a[k] !== !!b[k]) return false;
    if ((a.revive || 0) !== (b.revive || 0)) return false;
    if (!sameFx(a.fanfare, b.fanfare) || !sameFx(a.lastwords, b.lastwords)) return false;
    return TRIGGER_KEYS.every(k => sameFx(a[k], b[k]));
  }
  return sameFx(a.fx, b.fx);
}

// サニタイズ済みの持ち込みが標準セット＋標準デッキと同一内容かどうか
function isStandardLoadout(cards, deckList) {
  const ids = Object.keys(CARDS);
  if (Object.keys(cards).length !== ids.length) return false;
  for (const id of ids) {
    if (!sameCard(cards[id], CARDS[id])) return false;
  }
  if (deckList.length !== DECK_LIST.length) return false;
  const count = (list, id) => list.filter(x => x === id).length;
  return ids.every(id => count(deckList, id) === count(DECK_LIST, id));
}

// 持ち込みデータ { cards, deck } を解決する。
// - raw が未指定（null/undefined）→ 標準（フォールバックではない）
// - raw が不正・不成立 → 標準にフォールバック（fallback: true。呼び出し側で本人へ通知）
// - raw が有効 → サニタイズ済みセット＋デッキ。標準と同一内容なら custom: false
function resolveLoadout(raw) {
  const standard = () => ({ cards: CARDS, deckList: DECK_LIST.slice(), custom: false, fallback: false });
  if (raw == null) return standard();
  if (typeof raw !== 'object' || Array.isArray(raw)) return { ...standard(), fallback: true };
  const cards = sanitizeCardSet(raw.cards);
  const deckList = cards ? validateDeck(cards, raw.deck) : null;
  if (!cards || !deckList) return { ...standard(), fallback: true };
  return { cards, deckList, custom: !isStandardLoadout(cards, deckList), fallback: false };
}

// すでに解決済みの loadout かどうか（newGame/startGame へ直接渡された場合の判定）
function asLoadout(x) {
  if (x && typeof x === 'object' && x.cards && Array.isArray(x.deckList)) {
    return { cards: x.cards, deckList: x.deckList, custom: !!x.custom, fallback: !!x.fallback };
  }
  return resolveLoadout(x);
}

const START_HP = 20;
const START_HAND = 4;
const HAND_LIMIT = 9;
const FIELD_LIMIT = 5;
const MAX_ENERGY_CAP = 20; // 謎メンツの高コスト（最大20）に対応

function shuffle(a) {
  for (let i = a.length - 1; i > 0; i--) {
    const j = Math.floor(Math.random() * (i + 1));
    [a[i], a[j]] = [a[j], a[i]];
  }
  return a;
}

let cardUid = 1;
function makeCard(defId) { return { uid: cardUid++, defId }; }

function makePlayer(name, loadout) {
  const lo = asLoadout(loadout);
  return {
    name,
    cards: lo.cards, // このプレイヤーのカードセット（定義参照はここから引く）
    customDeck: lo.custom,
    hp: START_HP, maxhp: START_HP,
    energy: 0, maxEnergy: 0,
    deck: shuffle(lo.deckList.map(makeCard)), hand: [], discard: [],
    field: [], // フォロワー実体 { uid, defId, atk, hp, maxHp, sick, attacked }
  };
}

function newGame(name1, loadout1) {
  const lo1 = asLoadout(loadout1);
  const g = {
    phase: 'waiting', // waiting -> playing -> over
    loadouts: [lo1, null], // 再戦時に同じ持ち込みで作り直すために保持
    players: [makePlayer(name1 || 'プレイヤー1', lo1)],
    turn: 0,
    firstPlayer: null, // 対戦開始時にランダムで決まる（0 or 1）
    turnCount: 0,
    winner: null,
    lastPlay: null, // { who, name, text }
    log: [],
  };
  drawCards(g, g.players[0], START_HAND, true);
  return g;
}

function addLog(g, text, mark) {
  g.log.push({ text, mark: !!mark });
  if (g.log.length > 60) g.log.shift();
}

// firstPlayer を明示（0/1）するとその席が先攻。省略時はランダムに決める。
function startGame(g, name2, loadout2, firstPlayer) {
  const lo2 = asLoadout(loadout2);
  g.loadouts[1] = lo2;
  const p2 = makePlayer(name2 || 'プレイヤー2', lo2);
  g.players.push(p2);
  drawCards(g, p2, START_HAND, true);
  g.phase = 'playing';
  g.firstPlayer = (firstPlayer === 0 || firstPlayer === 1) ? firstPlayer : (Math.random() < 0.5 ? 0 : 1);
  g.turn = g.firstPlayer;
  addLog(g, `バトル開始！ ${g.players[0].name} vs ${p2.name}`, true);
  addLog(g, `${g.players[g.firstPlayer].name} が先攻、${g.players[1 - g.firstPlayer].name} が後攻`, true);
  startTurn(g, true);
}

// 山札切れ→捨て札再シャッフル、それも無ければ1ダメージ。手札上限を超える分は捨て札へ。
function drawCards(g, p, n, silent) {
  for (let i = 0; i < n; i++) {
    if (p.deck.length === 0) {
      if (p.discard.length > 0) {
        p.deck = shuffle(p.discard); p.discard = [];
        if (!silent) addLog(g, `${p.name} は捨て札をシャッフルして山札に戻した`);
      } else {
        p.hp -= 1;
        if (!silent) addLog(g, `${p.name} は山札切れで1ダメージ`);
        continue;
      }
    }
    const card = p.deck.pop();
    if (p.hand.length >= HAND_LIMIT) {
      p.discard.push(card);
      if (!silent) addLog(g, `${p.name} の手札が上限で ${p.cards[card.defId] ? p.cards[card.defId].name : card.defId} は捨て札に`);
    } else {
      p.hand.push(card);
    }
  }
}

// ターン開始: エネルギー最大値+1＆全回復、自軍フォロワーの召喚酔い・攻撃済みを解除、
// 1ドロー（試合の先手の初ターンのみドローなし）。
function startTurn(g, isFirst) {
  if (g.phase !== 'playing') return;
  const me = g.players[g.turn];
  g.turnCount++;
  me.maxEnergy = Math.min(MAX_ENERGY_CAP, me.maxEnergy + 1);
  me.energy = me.maxEnergy;
  me.shield = false; // リーダー防御は自分のターン開始で切れる
  for (const f of me.field) {
    f.sick = false;
    f.attacksUsed = 0;
    if (f.tapped) { f.tapped = false; f.attacked = true; } // タップ中はこのターン攻撃できない
    else f.attacked = false;
  }
  addLog(g, `${me.name} のターン（ターン${Math.ceil(g.turnCount / 2)}）`, true);
  if (!isFirst) {
    drawCards(g, me, 1, false);
    if (checkEnd(g)) return;
  }
  // ターン開始時トリガー
  for (const f of me.field.slice()) {
    const def = me.cards[f.defId];
    if (def && def.onTurnStart && me.field.includes(f) && f.hp > 0) {
      const parts = resolveFx(g, g.turn, def.onTurnStart, { sourceF: f });
      if (parts.length) addLog(g, `${def.name} のターン開始時： ${parts.join('、')}`);
    }
  }
  resolveDeaths(g);
  if (checkEnd(g)) return;
  g.lastPlay = null;
}

// ===== 拡張効果の解決ヘルパー =====
function randOf(arr) { return arr.length ? arr[Math.floor(Math.random() * arr.length)] : null; }
function aliveField(p) { return p.field.filter(f => f.hp > 0); }
function applyBuff(f, a, h) {
  f.atk = Math.max(0, f.atk + a);
  f.maxHp = Math.max(1, f.maxHp + h);
  f.hp += h;
  if (f.hp > f.maxHp) f.hp = f.maxHp;
}
function applyTempBuff(f, a, h) {
  const beforeAtk = f.atk;
  f.atk = Math.max(0, f.atk + a);
  f.tempAtk = (f.tempAtk || 0) + (f.atk - beforeAtk);
  f.maxHp = Math.max(1, f.maxHp + h);
  f.hp += h;
  if (f.hp > f.maxHp) f.hp = f.maxHp;
  f.tempHp = (f.tempHp || 0) + h;
}
function revertTempBuffs(p) {
  for (const f of p.field) {
    if (f.tempAtk) { f.atk = Math.max(0, f.atk - f.tempAtk); f.tempAtk = 0; }
    if (f.tempHp) {
      f.maxHp = Math.max(1, f.maxHp - f.tempHp);
      f.hp = Math.min(f.hp, f.maxHp);
      if (f.hp < 1) f.hp = 1; // 一時強化の終了で死なない
      f.tempHp = 0;
    }
  }
}
// フォロワーを手札に戻す（手札上限を超える場合は捨て札へ）
function bounceFollower(g, ownerPi, f) {
  const p = g.players[ownerPi];
  const i = p.field.indexOf(f);
  if (i < 0) return false;
  p.field.splice(i, 1);
  const card = { uid: f.uid, defId: f.defId };
  if (p.hand.length >= HAND_LIMIT) p.discard.push(card); else p.hand.push(card);
  return true;
}
// 埋め込み定義をプレイヤーのカードセットに登録して defId を返す（生成カード用）
function registerGenDef(p, def) {
  const id = `gen_${cardUid++}`;
  p.cards[id] = JSON.parse(JSON.stringify(def));
  return id;
}
function summonDefFollower(g, pi, def) {
  const me = g.players[pi];
  if (me.field.length >= FIELD_LIMIT) return null;
  const defId = registerGenDef(me, def);
  const f = {
    uid: cardUid++, defId, atk: def.atk, hp: def.hp, maxHp: def.hp,
    sick: !def.rush, attacked: false, granted: [], revivesUsed: 0, attacksUsed: 0,
    tapped: false, tempAtk: 0, tempHp: 0,
  };
  me.field.push(f);
  if (def.fanfare) {
    const parts = resolveFx(g, pi, def.fanfare, { sourceF: f });
    if (parts.length) addLog(g, `${def.name} のファンファーレ： ${parts.join('、')}`);
  }
  return f;
}

// 非ターゲット効果（ファンファーレ／ラストワード／対象不要スペル／各種トリガー）の解決。
// ctx: { sourceF: 効果の発生源フォロワー, attackerF: 攻撃してきたフォロワー,
//        combatTargetF: 戦闘相手フォロワー }
// ダメージでフォロワーが倒れても、ここでは倒壊処理をせず呼び出し側の resolveDeaths に任せる。
function resolveFx(g, pi, fx, ctx) {
  ctx = ctx || {};
  const me = g.players[pi];
  const foe = g.players[1 - pi];
  const parts = [];
  const nameOf = (p, f) => (p.cards[f.defId] ? p.cards[f.defId].name : f.defId);
  if (fx.dmgLeader) {
    if (fx.dmgLeader > 0) {
      if (foe.shield) parts.push(`${foe.name} のリーダーはダメージを受けなかった`);
      else { foe.hp -= fx.dmgLeader; parts.push(`${foe.name} に ${fx.dmgLeader} ダメージ`); }
    } else {
      const before = foe.hp;
      foe.hp = Math.min(foe.maxhp, foe.hp - fx.dmgLeader);
      parts.push(`${foe.name} のHP ${foe.hp - before} 回復`);
    }
  }
  if (fx.healLeader) {
    if (fx.healLeader > 0) {
      const before = me.hp;
      me.hp = Math.min(me.maxhp, me.hp + fx.healLeader);
      parts.push(`HP ${me.hp - before} 回復`);
    } else {
      me.hp += fx.healLeader;
      parts.push(`自分リーダーに ${-fx.healLeader} ダメージ`);
    }
  }
  if (fx.shieldLeader) { me.shield = true; parts.push('次の相手ターン、リーダーはダメージを受けない'); }
  if (fx.dmgAllFoe) {
    if (fx.dmgAllFoe > 0) {
      for (const f of foe.field) f.hp -= fx.dmgAllFoe;
      if (foe.field.length) parts.push(`相手フォロワー全体に ${fx.dmgAllFoe} ダメージ`);
    } else {
      for (const f of foe.field) f.hp = Math.min(f.maxHp, f.hp - fx.dmgAllFoe);
      if (foe.field.length) parts.push(`相手フォロワー全体を ${-fx.dmgAllFoe} 回復`);
    }
  }
  if (fx.healAllOwn) {
    for (const f of me.field) f.hp = Math.min(f.maxHp, f.hp + fx.healAllOwn);
    if (me.field.length) parts.push(`自分のフォロワー全体を ${fx.healAllOwn} 回復`);
  }
  if (fx.healSelf && ctx.sourceF) {
    ctx.sourceF.hp = Math.min(ctx.sourceF.maxHp, ctx.sourceF.hp + fx.healSelf);
    parts.push(`${nameOf(me, ctx.sourceF)} を ${fx.healSelf} 回復`);
  }
  const randDmg = (poolFn, spec, label) => {
    if (!spec) return;
    let hit = 0;
    for (let i = 0; i < (spec[1] || 1); i++) {
      const t = randOf(poolFn());
      if (!t) break;
      t.hp -= spec[0]; hit++;
    }
    if (hit) parts.push(`${label}にランダムに ${spec[0]} ダメージ×${hit}`);
  };
  randDmg(() => aliveField(foe), fx.dmgRandomFoe, '相手フォロワー');
  randDmg(() => aliveField(me), fx.dmgRandomOwn, '自分のフォロワー');
  randDmg(() => aliveField(me).concat(aliveField(foe)), fx.dmgRandomAll, '場のフォロワー');
  if (fx.destroyAllFoe && foe.field.length) {
    for (const f of foe.field) f.hp = 0;
    parts.push('相手フォロワー全体を破壊');
  }
  if (fx.destroyAllOther) {
    let n = 0;
    for (const p of g.players) for (const f of p.field) {
      if (f !== ctx.sourceF && f.hp > 0) { f.hp = 0; n++; }
    }
    if (n) parts.push(`他のフォロワー${n}体を破壊`);
  }
  const randDestroy = (p, count, excludeSource, label) => {
    if (!count) return;
    let n = 0;
    for (let i = 0; i < count; i++) {
      const pool = aliveField(p).filter(f => !excludeSource || f !== ctx.sourceF);
      const t = randOf(pool);
      if (!t) break;
      t.hp = 0; n++;
    }
    if (n) parts.push(`${label}${n}体を破壊`);
  };
  randDestroy(foe, fx.destroyRandomFoe, false, '相手フォロワー');
  randDestroy(me, fx.destroyOwnRandom, true, '自分のフォロワー');
  if (fx.destroyAttacker && ctx.attackerF) {
    ctx.attackerF.hp = 0;
    parts.push(`${nameOf(foe, ctx.attackerF)} を破壊`);
  }
  const bounceList = (ownerPi, list, label) => {
    let n = 0;
    for (const f of list.slice()) if (bounceFollower(g, ownerPi, f)) n++;
    if (n) parts.push(`${label}${n}体を手札に戻した`);
  };
  if (fx.bounceAll) { bounceList(pi, me.field, '自分のフォロワー'); bounceList(1 - pi, foe.field, '相手フォロワー'); }
  if (fx.bounceAllFoe) bounceList(1 - pi, foe.field, '相手フォロワー');
  if (fx.bounceOwnAllOther) bounceList(pi, me.field.filter(f => f !== ctx.sourceF), '自分の他のフォロワー');
  const randBounce = (ownerPi, count, excludeSource, label) => {
    if (!count) return;
    let n = 0;
    for (let i = 0; i < count; i++) {
      const pool = aliveField(g.players[ownerPi]).filter(f => !excludeSource || f !== ctx.sourceF);
      const t = randOf(pool);
      if (!t) break;
      if (bounceFollower(g, ownerPi, t)) n++;
    }
    if (n) parts.push(`${label}${n}体を手札に戻した`);
  };
  randBounce(1 - pi, fx.bounceRandomFoe, false, '相手フォロワー');
  randBounce(pi, fx.bounceOwnRandom, true, '自分のフォロワー');
  const buffList = (list, spec, temp, label) => {
    if (!spec || !list.length) return;
    for (const f of list) (temp ? applyTempBuff : applyBuff)(f, spec[0], spec[1]);
    const sgn = (n) => (n > 0 ? `+${n}` : `${n}`);
    parts.push(`${label}を ${sgn(spec[0])}/${sgn(spec[1])}`);
  };
  buffList(me.field, fx.buffAllOwn, false, '自分のフォロワー全体');
  buffList(me.field, fx.buffAllOwnTemp, true, 'このターン自分のフォロワー全体');
  buffList(foe.field, fx.buffAllFoe, false, '相手フォロワー全体');
  const randBuff = (p, spec, label) => {
    if (!spec) return;
    let n = 0;
    for (let i = 0; i < (spec[2] || 1); i++) {
      const t = randOf(aliveField(p));
      if (!t) break;
      applyBuff(t, spec[0], spec[1]); n++;
    }
    if (n) {
      const sgn = (v) => (v > 0 ? `+${v}` : `${v}`);
      parts.push(`${label}をランダムに ${sgn(spec[0])}/${sgn(spec[1])}×${n}`);
    }
  };
  randBuff(me, fx.buffRandomOwn, '自分のフォロワー');
  randBuff(foe, fx.buffRandomFoe, '相手フォロワー');
  if (fx.buffSelf && ctx.sourceF) { applyBuff(ctx.sourceF, fx.buffSelf[0], fx.buffSelf[1]); parts.push(`${nameOf(me, ctx.sourceF)} を強化`); }
  if (fx.buffSelfTemp && ctx.sourceF) { applyTempBuff(ctx.sourceF, fx.buffSelfTemp[0], fx.buffSelfTemp[1]); parts.push(`このターン ${nameOf(me, ctx.sourceF)} を強化`); }
  if (fx.debuffAttacker && ctx.attackerF) { applyBuff(ctx.attackerF, fx.debuffAttacker[0], fx.debuffAttacker[1]); parts.push(`${nameOf(foe, ctx.attackerF)} を弱体化`); }
  if (fx.debuffCombatTarget && ctx.combatTargetF) { applyBuff(ctx.combatTargetF, fx.debuffCombatTarget[0], fx.debuffCombatTarget[1]); parts.push(`${nameOf(foe, ctx.combatTargetF)} を弱体化`); }
  const setHp = (f, n) => { f.maxHp = Math.max(f.maxHp, n); f.hp = n; };
  if (fx.setHpAll) { for (const p of g.players) for (const f of p.field) setHp(f, fx.setHpAll); parts.push(`場のフォロワーすべての体力を${fx.setHpAll}にした`); }
  if (fx.setHpOwnAll) { for (const f of me.field) setHp(f, fx.setHpOwnAll); if (me.field.length) parts.push(`自分のフォロワーすべての体力を${fx.setHpOwnAll}にした`); }
  if (fx.setHpRandomFoe) {
    const t = randOf(aliveField(foe));
    if (t) { setHp(t, fx.setHpRandomFoe); parts.push(`${nameOf(foe, t)} の体力を${fx.setHpRandomFoe}にした`); }
  }
  if (fx.tapAllFoe && foe.field.length) {
    for (const f of foe.field) { f.tapped = true; f.attacked = true; }
    parts.push('相手フォロワー全体をタップ');
  }
  if (fx.tapRandomFoe) {
    let n = 0;
    for (let i = 0; i < fx.tapRandomFoe; i++) {
      const pool = aliveField(foe).filter(f => !f.tapped);
      const t = randOf(pool);
      if (!t) break;
      t.tapped = true; t.attacked = true; n++;
    }
    if (n) parts.push(`相手フォロワー${n}体をタップ`);
  }
  if (fx.readyAllOwn || fx.rushAllOwn) {
    for (const f of me.field) { f.sick = false; f.attacked = false; f.attacksUsed = 0; f.tapped = false; }
    if (me.field.length) parts.push('自分のフォロワーすべてが攻撃できるようになった');
  }
  if (fx.readySelf && ctx.sourceF) {
    ctx.sourceF.attacked = false; ctx.sourceF.sick = false; ctx.sourceF.attacksUsed = 0;
    parts.push(`${nameOf(me, ctx.sourceF)} をアンタップ`);
  }
  if (fx.gainMaxEnergy) {
    me.maxEnergy = Math.min(MAX_ENERGY_CAP, me.maxEnergy + fx.gainMaxEnergy);
    me.energy += fx.gainMaxEnergy;
    parts.push(`エネルギーの最大値が${me.maxEnergy}になった`);
  }
  if (fx.loseMaxEnergy) {
    me.maxEnergy = Math.max(0, me.maxEnergy - fx.loseMaxEnergy);
    me.energy = Math.min(me.energy, me.maxEnergy);
    parts.push(`エネルギーの最大値が${me.maxEnergy}になった`);
  }
  if (fx.gainEnergy) { me.energy += fx.gainEnergy; parts.push(`エネルギーを${fx.gainEnergy}回復`); }
  const mill = (p, n, label) => {
    if (!n) return;
    let done = 0;
    for (let i = 0; i < n && p.deck.length; i++) { p.discard.push(p.deck.pop()); done++; }
    if (done) parts.push(`${label}の山札を${done}枚墓地へ送った`);
  };
  mill(foe, fx.millFoe, '相手');
  mill(me, fx.millSelf, '自分');
  if (fx.summon) {
    const def = me.cards[TOKEN_ID];
    if (def) {
      let made = 0;
      for (let i = 0; i < fx.summon && me.field.length < FIELD_LIMIT; i++) {
        me.field.push({ uid: cardUid++, defId: TOKEN_ID, atk: def.atk, hp: def.hp, maxHp: def.hp, sick: true, attacked: false, granted: [], revivesUsed: 0, attacksUsed: 0, tapped: false, tempAtk: 0, tempHp: 0 });
        made++;
      }
      if (made) parts.push(`ミニスライムを${made}体出した`);
    }
  }
  if (fx.summonDefs) {
    for (const e of fx.summonDefs) {
      let made = 0;
      for (let i = 0; i < e.count; i++) if (summonDefFollower(g, pi, e.def)) made++;
      if (made) parts.push(`「${e.def.name}」を${made}体出した`);
    }
  }
  if (fx.addToHand) {
    for (const e of fx.addToHand) {
      for (let i = 0; i < e.count; i++) {
        const card = { uid: cardUid++, defId: registerGenDef(me, e.def) };
        if (me.hand.length >= HAND_LIMIT) me.discard.push(card); else me.hand.push(card);
      }
      parts.push(`「${e.def.name}」を${e.count}枚手札に加えた`);
    }
  }
  if (fx.addToDeck) {
    for (const e of fx.addToDeck) {
      for (let i = 0; i < e.count; i++) me.deck.push({ uid: cardUid++, defId: registerGenDef(me, e.def) });
      shuffle(me.deck);
      parts.push(`「${e.def.name}」を${e.count}枚山札に加えた`);
    }
  }
  if (fx.discardAllHand && me.hand.length) {
    const n = me.hand.length;
    me.discard.push(...me.hand); me.hand = [];
    parts.push(`手札${n}枚を捨てた`);
  }
  if (fx.loot) {
    drawCards(g, me, fx.loot[0], false);
    const n = Math.min(fx.loot[1], me.hand.length);
    for (let i = 0; i < n; i++) {
      const idx = Math.floor(Math.random() * me.hand.length);
      me.discard.push(me.hand.splice(idx, 1)[0]);
    }
    parts.push(`${fx.loot[0]}枚ドローして${n}枚捨てた`);
  }
  if (fx.drawFoe) { drawCards(g, foe, fx.drawFoe, false); parts.push(`相手が${fx.drawFoe}枚ドロー`); }
  if (fx.draw) {
    if (fx.draw > 0) { drawCards(g, me, fx.draw, false); parts.push(`${fx.draw}枚ドロー`); }
    else {
      const n = Math.min(-fx.draw, me.hand.length);
      for (let i = 0; i < n; i++) {
        const idx = Math.floor(Math.random() * me.hand.length);
        me.discard.push(me.hand.splice(idx, 1)[0]);
      }
      if (n) parts.push(`手札を ${n} 枚捨てた`);
    }
  }
  return parts;
}

// 対象フォロワーにラストワード効果を付与する。付与は場を離れるまで有効で、
// 複数の付与が重なってもよい（破壊時にすべて発動する）。
function applyGrant(targetF, grantFx) {
  if (!targetF || !grantFx) return;
  if (!Array.isArray(targetF.granted)) targetF.granted = [];
  targetF.granted.push(JSON.parse(JSON.stringify(grantFx)));
}

// カードの対象選択が「任意」かどうか（付与だけが対象を取る効果の場合）。
// 任意なら、対象を選ばなくてもカードは使える（付与だけが発動しない）。
function isTargetOptional(def) {
  if (!def) return false;
  if (def.type === 'follower') return !!(def.fanfare && def.fanfare.grantLastwords);
  const fx = def.fx || {};
  return !!fx.grantLastwords && !fx.dmgTarget && !fx.destroyTarget && !fx.buffTarget && !fx.buffTargetTemp && !fx.debuffTarget && !fx.setHpTarget && !fx.tapTarget && !fx.bounceTarget;
}

// 体力0以下のフォロワーを場から墓地へ送り、ラストワードを解決する。
// ラストワードで新たな破壊が起きてもよいよう、無くなるまで繰り返す。
function resolveDeaths(g) {
  let guard = 0;
  while (guard++ < 20) {
    const dead = [];
    g.players.forEach((p, pi) => {
      for (let i = p.field.length - 1; i >= 0; i--) {
        const f = p.field[i];
        if (f.hp > 0) continue;
        const def = p.cards[f.defId];
        // 踏みとどまり（revive）：破壊されるとき体力を残して場に残る
        if (def && def.revive && (f.revivesUsed || 0) < def.revive) {
          f.revivesUsed = (f.revivesUsed || 0) + 1;
          f.hp = def.reviveHp || 1;
          f.maxHp = Math.max(f.maxHp, f.hp);
          addLog(g, `${def.name} は体力${f.hp}で踏みとどまった`);
          continue;
        }
        dead.unshift({ owner: pi, f }); p.field.splice(i, 1);
      }
    });
    if (!dead.length) break;
    for (const d of dead) {
      const def = g.players[d.owner].cards[d.f.defId];
      g.players[d.owner].discard.push({ uid: d.f.uid, defId: d.f.defId });
      addLog(g, `${def.name} は破壊された`);
      if (def.lastwords) {
        const parts = resolveFx(g, d.owner, def.lastwords, { sourceF: d.f });
        if (parts.length) addLog(g, `${def.name} のラストワード： ${parts.join('、')}`);
      }
      // 付与されていたラストワードもすべて発動する
      for (const gf of (d.f.granted || [])) {
        const parts = resolveFx(g, d.owner, gf, { sourceF: d.f });
        if (parts.length) addLog(g, `${def.name} の付与ラストワード： ${parts.join('、')}`);
      }
    }
    if (checkEnd(g)) return;
  }
}

// カードを出す。
// target: ターゲットを取るスペルのみ { side: 'foe' | 'own', uid }（対象フォロワーの uid）
function playCard(g, pi, handIndex, target) {
  if (g.phase !== 'playing') return { error: 'ゲームが始まっていません' };
  if (pi !== g.turn) return { error: '相手のターンです' };
  const me = g.players[pi];
  const foe = g.players[1 - pi];
  const card = me.hand[handIndex];
  if (!card) return { error: 'そのカードはありません' };
  const def = me.cards[card.defId];
  if (!def) return { error: 'そのカードはありません' };
  if (def.cost > me.energy) return { error: 'エネルギーが足りません' };

  if (def.type === 'follower') {
    if (me.field.length >= FIELD_LIMIT) return { error: '場が満員です（最大5体）' };
    // ファンファーレの付与：対象は「出す前に場にいる」自軍フォロワー（自分自身は対象にできない）。
    // 対象の指定は任意で、指定がなければ付与だけ発動しない。
    const grantFx = def.fanfare && def.fanfare.grantLastwords;
    let grantTargetF = null;
    if (grantFx && target) {
      if (target.side !== 'own') return { error: '自分のフォロワーを選んでください' };
      grantTargetF = me.field.find(f => f.uid === target.uid);
      if (!grantTargetF) return { error: '対象のフォロワーがいません' };
    }
    me.energy -= def.cost;
    me.hand.splice(handIndex, 1);
    const f = {
      uid: card.uid, defId: card.defId,
      atk: def.atk, hp: def.hp, maxHp: def.hp,
      sick: !def.rush, attacked: false, granted: [],
      revivesUsed: 0, attacksUsed: 0, tapped: false, tempAtk: 0, tempHp: 0,
    };
    me.field.push(f);
    g.lastPlay = { who: me.name, name: def.name, text: def.text };
    addLog(g, `${me.name} は「${def.name}」を出した（${def.atk}/${def.hp}）`);
    if (def.fanfare) {
      const parts = resolveFx(g, pi, def.fanfare, { sourceF: f });
      if (parts.length) addLog(g, `${def.name} のファンファーレ： ${parts.join('、')}`);
    }
    if (grantFx && grantTargetF) {
      applyGrant(grantTargetF, grantFx);
      const tDef = me.cards[grantTargetF.defId];
      addLog(g, `${def.name} のファンファーレ： ${tDef.name} に「ラストワード：${describeFx(grantFx).join('、')}」を付与`);
    }
  } else {
    // スペル
    let targetF = null;
    if (def.needsTarget) {
      if (!target) {
        // 付与だけが対象を取るスペルは、対象なしでも使える（付与だけ発動しない）
        if (!isTargetOptional(def)) return { error: '対象を選んでください' };
      } else {
        if (target.side !== 'foe' && target.side !== 'own') return { error: '対象を選んでください' };
        if (def.needsTarget === 'foe' && target.side !== 'foe') return { error: '相手のフォロワーを選んでください' };
        if (def.needsTarget === 'own' && target.side !== 'own') return { error: '自分のフォロワーを選んでください' };
        // needsTarget === 'any' はどちらでもよい
        const owner = target.side === 'foe' ? foe : me;
        targetF = owner.field.find(f => f.uid === target.uid);
        if (!targetF) return { error: '対象のフォロワーがいません' };
      }
    }
    me.energy -= def.cost;
    me.hand.splice(handIndex, 1);
    me.discard.push(card);
    g.lastPlay = { who: me.name, name: def.name, text: def.text };
    const parts = [];
    const targetDef = targetF ? (target.side === 'foe' ? foe : me).cards[targetF.defId] : null;
    if (def.fx.dmgTarget) {
      if (def.fx.dmgTarget > 0) { targetF.hp -= def.fx.dmgTarget; parts.push(`${targetDef.name} に ${def.fx.dmgTarget} ダメージ`); }
      else { // マイナスは対象の回復（最大体力を超えない）
        const before = targetF.hp;
        targetF.hp = Math.min(targetF.maxHp, targetF.hp - def.fx.dmgTarget);
        parts.push(`${targetDef.name} の体力 ${targetF.hp - before} 回復`);
      }
    }
    if (def.fx.destroyTarget) { targetF.hp = 0; parts.push(`${targetDef.name} を破壊`); }
    if (def.fx.buffTarget) {
      const [ba, bh] = def.fx.buffTarget;
      targetF.atk = Math.max(0, targetF.atk + ba); // 攻撃力は0未満にならない
      targetF.maxHp = Math.max(1, targetF.maxHp + bh);
      targetF.hp += bh;
      if (targetF.hp > targetF.maxHp) targetF.hp = targetF.maxHp;
      const sgn = (n) => (n > 0 ? `+${n}` : `${n}`);
      parts.push(`${targetDef.name} を ${sgn(ba)}/${sgn(bh)}`);
    }
    if (def.fx.debuffTarget && targetF) {
      applyBuff(targetF, def.fx.debuffTarget[0], def.fx.debuffTarget[1]);
      parts.push(`${targetDef.name} を弱体化`);
    }
    if (def.fx.setHpTarget && targetF) {
      targetF.maxHp = Math.max(targetF.maxHp, def.fx.setHpTarget);
      targetF.hp = def.fx.setHpTarget;
      parts.push(`${targetDef.name} の体力を${def.fx.setHpTarget}にした`);
    }
    if (def.fx.tapTarget && targetF) {
      targetF.tapped = true; targetF.attacked = true;
      parts.push(`${targetDef.name} をタップ`);
    }
    if (def.fx.buffTargetTemp && targetF) {
      applyTempBuff(targetF, def.fx.buffTargetTemp[0], def.fx.buffTargetTemp[1]);
      parts.push(`このターン ${targetDef.name} を強化`);
    }
    if (def.fx.bounceTarget && targetF) {
      bounceFollower(g, target.side === 'foe' ? 1 - pi : pi, targetF);
      parts.push(`${targetDef.name} を手札に戻した`);
    }
    if (def.fx.grantLastwords && targetF) {
      applyGrant(targetF, def.fx.grantLastwords);
      parts.push(`${targetDef.name} に「ラストワード：${describeFx(def.fx.grantLastwords).join('、')}」を付与`);
    }
    parts.push(...resolveFx(g, pi, def.fx));
    addLog(g, `${me.name} の「${def.name}」： ${parts.join('、') || def.text}`);
  }
  resolveDeaths(g);
  checkEnd(g);
  return { ok: true };
}

// フォロワーの攻撃。
// target: { type: 'leader' } または { type: 'follower', uid }
function attack(g, pi, attackerUid, target) {
  if (g.phase !== 'playing') return { error: 'ゲームが始まっていません' };
  if (pi !== g.turn) return { error: '相手のターンです' };
  const me = g.players[pi];
  const foe = g.players[1 - pi];
  const atk = me.field.find(f => f.uid === attackerUid);
  if (!atk) return { error: 'そのフォロワーはいません' };
  const atkDef = me.cards[atk.defId];
  if (!target || (target.type !== 'leader' && target.type !== 'follower')) return { error: '攻撃対象を選んでください' };
  if (atk.sick && !(atkDef.rushVsFollower && target.type === 'follower')) {
    return { error: '出したターンには攻撃できません（召喚酔い）' };
  }
  if (atk.attacked) return { error: 'このフォロワーはすでに攻撃しました' };
  if (atk.atk <= 0) return { error: '攻撃力が0のフォロワーは攻撃できません' };
  if (target.type === 'leader' && atkDef.cantAttackLeader) return { error: 'このフォロワーはリーダーを攻撃できません' };
  if (target.type === 'follower' && atkDef.cantAttackFollower) return { error: 'このフォロワーはフォロワーを攻撃できません' };

  const wards = foe.field.filter(f => foe.cards[f.defId].ward && f.hp > 0);
  let tf = null;
  if (target.type === 'leader') {
    if (wards.length && !atkDef.unblockable) return { error: '守護がいるためリーダーを攻撃できません' };
  } else {
    tf = foe.field.find(f => f.uid === target.uid);
    if (!tf) return { error: '対象のフォロワーがいません' };
    if (wards.length && !foe.cards[tf.defId].ward && !atkDef.unblockable) {
      return { error: '守護のフォロワーを攻撃しなければなりません' };
    }
  }

  atk.attacksUsed = (atk.attacksUsed || 0) + 1;
  const maxAttacks = atkDef.doubleAttack ? 2 : 1;
  atk.attacked = atk.attacksUsed >= maxAttacks;
  atk.sick = false;

  // 攻撃時トリガー（自分＋味方の攻撃に反応するもの）
  if (atkDef.onAttack) {
    const parts = resolveFx(g, pi, atkDef.onAttack, { sourceF: atk, combatTargetF: tf });
    if (parts.length) addLog(g, `${atkDef.name} の攻撃時： ${parts.join('、')}`);
  }
  for (const ally of me.field.slice()) {
    if (ally === atk || ally.hp <= 0) continue;
    const aDef = me.cards[ally.defId];
    if (aDef && aDef.onAllyAttack) {
      const parts = resolveFx(g, pi, aDef.onAllyAttack, { sourceF: ally });
      if (parts.length) addLog(g, `${aDef.name}： ${parts.join('、')}`);
    }
  }
  // 防御時トリガー
  if (tf && tf.hp > 0) {
    const tfDef = foe.cards[tf.defId];
    if (tfDef.onBlock) {
      const parts = resolveFx(g, 1 - pi, tfDef.onBlock, { sourceF: tf, attackerF: atk });
      if (parts.length) addLog(g, `${tfDef.name} の防御時： ${parts.join('、')}`);
    }
  }

  if (atk.hp > 0 && me.field.includes(atk)) {
    if (target.type === 'leader') {
      if (foe.shield) {
        addLog(g, `${atkDef.name} の攻撃： ${foe.name} のリーダーはダメージを受けなかった`);
      } else {
        foe.hp -= atk.atk;
        addLog(g, `${atkDef.name} の攻撃： ${foe.name} に ${atk.atk} ダメージ`);
      }
    } else if (tf && foe.field.includes(tf)) {
      const tfDef = foe.cards[tf.defId];
      const dmgToTf = atk.atk;
      const dmgToAtk = tf.atk;
      tf.hp -= dmgToTf;
      if (tfDef.combatImmune && tf.hp < 1) tf.hp = 1;
      atk.hp -= dmgToAtk;
      if (atkDef.combatImmune && atk.hp < 1) atk.hp = 1;
      addLog(g, `${atkDef.name} の攻撃： ${tfDef.name} と戦闘（${dmgToTf} ⇔ ${dmgToAtk}）`);
      // 戦闘勝利時トリガー
      if (tf.hp <= 0 && atk.hp > 0 && atkDef.onCombatWin) {
        const parts = resolveFx(g, pi, atkDef.onCombatWin, { sourceF: atk, combatTargetF: tf });
        if (parts.length) addLog(g, `${atkDef.name} の戦闘勝利時： ${parts.join('、')}`);
      }
    }
  }
  resolveDeaths(g);
  checkEnd(g);
  return { ok: true };
}

function endTurn(g, pi) {
  if (g.phase !== 'playing') return { error: 'ゲームが始まっていません' };
  if (pi !== g.turn) return { error: '相手のターンです' };
  const me = g.players[pi];
  // ターン終了時トリガー
  for (const f of me.field.slice()) {
    const def = me.cards[f.defId];
    if (def && def.onTurnEnd && me.field.includes(f) && f.hp > 0) {
      const parts = resolveFx(g, pi, def.onTurnEnd, { sourceF: f });
      if (parts.length) addLog(g, `${def.name} のターン終了時： ${parts.join('、')}`);
    }
  }
  resolveDeaths(g);
  if (checkEnd(g)) return { ok: true };
  // ターン終了時に手札に戻るフォロワー
  for (const f of me.field.slice()) {
    const def = me.cards[f.defId];
    if (def && def.returnEndTurn && f.hp > 0) {
      bounceFollower(g, pi, f);
      addLog(g, `${def.name} は手札に戻った`);
    }
  }
  revertTempBuffs(me); // このターン限りの強化を戻す
  resolveDeaths(g);
  if (checkEnd(g)) return { ok: true };
  addLog(g, `${g.players[pi].name} はターン終了`);
  g.turn = 1 - g.turn;
  startTurn(g, false);
  return { ok: true };
}

// 降参：自分の意思でいつでも降参でき、降参した側の負け。
function surrender(g, pi) {
  if (g.phase !== 'playing') return { error: 'ゲームが始まっていません' };
  addLog(g, `${g.players[pi].name} が降参した`);
  g.players[pi].hp = 0;
  checkEnd(g);
  return { ok: true };
}

// 勝敗判定：両者同時HP0なら手番プレイヤーの勝ち。
function checkEnd(g) {
  if (g.phase !== 'playing') return false;
  const [p0, p1] = g.players;
  if (p0.hp > 0 && p1.hp > 0) return false;
  g.phase = 'over';
  let loserIdx;
  if (p0.hp <= 0 && p1.hp <= 0) loserIdx = 1 - g.turn;
  else loserIdx = p0.hp <= 0 ? 0 : 1;
  g.winner = 1 - loserIdx;
  p0.hp = Math.max(0, p0.hp); p1.hp = Math.max(0, p1.hp);
  addLog(g, `${g.players[g.winner].name} の勝利！`, true);
  return true;
}

function restart(g) {
  const names = g.players.map(p => p.name);
  const loadouts = g.loadouts;
  const fresh = newGame(names[0], loadouts[0]);
  Object.assign(g, fresh);
  startGame(g, names[1], loadouts[1]);
}

// フォロワーの公開ビュー（場は両者とも公開情報）。cards は持ち主のセット。
// 付与されたラストワードも効果説明（fxText）に含めて両者に見えるようにする。
function followerView(f, cards) {
  const def = cards[f.defId];
  const fxText = describeCard(def);
  for (const gf of (f.granted || [])) fxText.push(`付与：ラストワード：${describeFx(gf).join('、')}`);
  return {
    uid: f.uid, defId: f.defId,
    name: def.name, icon: def.icon, color: def.color, cost: def.cost,
    atk: f.atk, hp: f.hp, maxHp: f.maxHp, attr: def.attr || null,
    ward: !!def.ward, rush: !!def.rush,
    sick: f.sick, canAttack: (!f.sick || !!def.rushVsFollower) && !f.attacked && f.atk > 0,
    grantedCount: (f.granted || []).length,
    text: def.text,
    fxText,
  };
}

// クライアントへ送る「そのプレイヤーから見た」状態。
// 自分の手札だけ中身を含み、相手は手札枚数・山札枚数のみ（場は公開）。
function viewFor(g, pi) {
  const me = g.players[pi];
  const foe = g.players[1 - pi];
  const pub = (p) => p ? ({
    name: p.name,
    hp: Math.max(0, p.hp), maxhp: p.maxhp,
    energy: p.energy, maxEnergy: p.maxEnergy,
    handCount: p.hand.length, deckCount: p.deck.length,
    field: p.field.map(f => followerView(f, p.cards)),
  }) : null;
  return {
    phase: g.phase,
    turn: g.turn,
    firstPlayer: g.firstPlayer != null ? g.firstPlayer : null,
    turnNumber: Math.ceil(Math.max(1, g.turnCount) / 2),
    youAre: pi,
    isMyTurn: g.phase === 'playing' && g.turn === pi,
    winner: g.winner,
    winnerName: g.winner != null ? g.players[g.winner].name : null,
    turnCount: g.turnCount,
    me: me ? {
      ...pub(me),
      customDeck: !!me.customDeck,
      hand: me.hand.map(c => {
        const def = me.cards[c.defId];
        return {
          uid: c.uid, defId: c.defId, type: def.type,
          name: def.name, icon: def.icon, color: def.color, cost: def.cost, attr: def.attr || null,
          atk: def.atk, hp: def.hp, ward: !!def.ward, rush: !!def.rush,
          needsTarget: def.needsTarget || null,
          targetOptional: isTargetOptional(def),
          text: def.text,
          fxText: describeCard(def),
        };
      }),
    } : null,
    foe: pub(foe),
    lastPlay: g.lastPlay,
    log: g.log.slice(-40),
  };
}

const __exports = {
  CARDS, DECK_LIST, DECK_SIZE, MAX_COPIES, TOKEN_ID, MAX_CARD_KINDS, MAX_ENERGY_CAP, ATTRS,
  newGame, startGame, playCard, attack, endTurn, surrender, restart, viewFor,
  resolveLoadout, sanitizeCardSet, sanitizeCard, validateDeck, describeFx, describeCard, isTargetOptional,
  // テスト用に内部関数も公開
  _internal: { makePlayer, makeCard, drawCards, startTurn, checkEnd, resolveDeaths, resolveFx, isStandardLoadout },
};
if (typeof module !== 'undefined' && module.exports) module.exports = __exports;
if (typeof window !== 'undefined') window.MonsterGame = __exports;
