// モンスターバトル ゲームロジック（サーバー審判方式）
// シャドウバース風：モンスターを場に出して戦わせ、相手リーダーのHPを0にする。
// カードバトル オンライン版（cardbattle-online）の基盤を流用し、ルールを差し替えたもの。
// - 状態はサーバーが一元管理し、クライアントには viewFor() で
//   「そのプレイヤーが見てよい情報」だけを渡す（相手の手札は枚数のみ、場は公開情報）。
// - カード編集対応：各プレイヤーは自分の編集カードセット＋自作デッキ（30枚）を持ち込める。
//   持ち込みデータは resolveLoadout() で検証・サニタイズし、不正・不成立なら標準に
//   フォールバックする（fallback: true を返し、呼び出し側が本人へ通知する）。
//   モンスター／スペルの定義参照は「そのカードの持ち主のセット」から引く。
//
// ルール要点:
// - リーダーHP 20。手札4枚スタート、デッキ30枚。
// - エネルギー（マナ）は3からスタートし、自分のターン開始時に最大値+1（上限20）＆全回復。
//   デッキの色混合による開始マナ減少は未決定のため未実装（READMEの未決定事項参照）。
// - ターン開始時に1ドロー（先攻の1ターン目のみなし）。手札上限9枚。
// - 先攻1ターン目は攻撃できない。ターン開始時に山札から引けなければLOで負け。
// - モンスターは場に最大5体。出してすぐは攻撃できない（召喚酔い）。「疾走」は即攻撃可。
// - モンスターはターンに1回、相手モンスターか相手リーダーを攻撃できる。
//   モンスター同士は攻撃力分を同時に与え合う。体力0以下で破壊され捨て札（墓地）へ。
// - 「守護」がいる間、相手はリーダーや他モンスターを攻撃できない。
// - ファンファーレ（場に出たとき）／ラストワード（破壊されたとき）効果あり。進化はなし。
// - 山札切れの捨て札再シャッフルはしない。効果ドローで引けない分は不発。
// - 両者同時にHP0になった場合は手番プレイヤーの勝ち。

// ===== カード定義（標準セット） =====
// follower: { type:'follower', cost, atk, hp, ward?, rush?, fanfare?, lastwords? }
// spell:    { type:'spell', cost, fx, needsTarget?: 'foe' | 'own' }
// fx（共通の効果語彙）: 1つの効果オブジェクトに複数のキーを同時に持てる（複数効果）。
//   dmgLeader n … 相手リーダーに n ダメージ
//   healLeader n … 自分リーダーを n 回復
//   draw n … n 枚ドロー
//   dmgAllFoe n … 相手モンスター全体に n ダメージ
//   summon n … ミニスライムを n 体出す（数値＝出る数。場に空きがある分だけ。
//               旧データの 'slime_token' 文字列は 1 体として読み替える＝後方互換）
//   grantLastwords fx … 対象の自分のモンスター1体に、ラストワード効果 fx を付与する
//               （ファンファーレ／スペル専用・対象は任意：選ばなければ付与しない。
//                付与された効果は、そのモンスターが場を離れるまで有効で、
//                破壊されたときにラストワードとして発動する）
//   dmgTarget n … 対象の相手モンスターに n ダメージ（スペル専用・要ターゲット）
//   destroyTarget true … 対象の相手モンスターを破壊（スペル専用・要ターゲット）
//   buffTarget [a,h] … 対象の自分のモンスターを +a/+h（スペル専用・要ターゲット）
// 数値効果はマイナスも可（意味は符号で反転する）:
//   dmgLeader/dmgTarget/dmgAllFoe のマイナスは回復（最大HP・最大体力を超えない）、
//   healLeader のマイナスは自分リーダーへのダメージ、
//   draw のマイナスは手札をランダムに捨てる、
//   buffTarget のマイナスは弱体化（攻撃力は0未満にならない。体力を0以下にすれば破壊される）。
const CARDS = {
  // --- モンスター（13種） ---
  slime:    { type: 'follower', name: 'スライム', icon: '🟢', color: '#58a05c', cost: 1, atk: 1, hp: 2, text: 'ぷにぷにした体。' },
  goblin:   { type: 'follower', name: 'ゴブリン', icon: '👺', color: '#7a9e43', cost: 1, atk: 2, hp: 1, text: '攻撃的だが打たれ弱い。' },
  wolf:     { type: 'follower', name: 'オオカミ', icon: '🐺', color: '#6b7f8e', cost: 2, atk: 3, hp: 2, text: '群れを離れた一匹狼。' },
  knight:   { type: 'follower', name: 'ガードナイト', icon: '🛡️', color: '#4a6fa5', cost: 2, atk: 2, hp: 3, ward: true, text: '守護：相手はこのモンスターを攻撃しなければならない。' },
  fairy:    { type: 'follower', name: 'フェアリー', icon: '🧚', color: '#c77dbb', cost: 2, atk: 1, hp: 1, fanfare: { draw: 1 }, text: 'ファンファーレ：カードを1枚引く。' },
  skeleton: { type: 'follower', name: 'スケルトン', icon: '💀', color: '#8f8f8f', cost: 2, atk: 2, hp: 1, lastwords: { dmgLeader: 1 }, text: 'ラストワード：相手リーダーに1ダメージ。' },
  assassin: { type: 'follower', name: 'アサシン', icon: '🗡️', color: '#5b4a8a', cost: 3, atk: 3, hp: 1, rush: true, text: '疾走：出したターンから攻撃できる。' },
  mage:     { type: 'follower', name: 'メイジ', icon: '🔮', color: '#7a4a9e', cost: 3, atk: 2, hp: 2, fanfare: { dmgLeader: 2 }, text: 'ファンファーレ：相手リーダーに2ダメージ。' },
  treant:   { type: 'follower', name: 'トレント', icon: '🌳', color: '#4e7a3a', cost: 3, atk: 2, hp: 4, lastwords: { summon: 1 }, text: 'ラストワード：ミニスライム1体を出す。' },
  unicorn:  { type: 'follower', name: 'ユニコーン', icon: '🦄', color: '#d8a7c3', cost: 4, atk: 3, hp: 3, fanfare: { healLeader: 3 }, text: 'ファンファーレ：リーダーを3回復。' },
  golem:    { type: 'follower', name: 'ゴーレム', icon: '🗿', color: '#8a6d3b', cost: 4, atk: 3, hp: 5, ward: true, text: '守護：相手はこのモンスターを攻撃しなければならない。' },
  phoenix:  { type: 'follower', name: 'フェニックス', icon: '🔥', color: '#d84a1f', cost: 5, atk: 4, hp: 3, lastwords: { dmgLeader: 2 }, text: 'ラストワード：相手リーダーに2ダメージ。' },
  dragon:   { type: 'follower', name: 'ドラゴン', icon: '🐉', color: '#b03a2e', cost: 6, atk: 5, hp: 5, fanfare: { dmgAllFoe: 2 }, text: 'ファンファーレ：相手モンスター全体に2ダメージ。' },
  // トークン（デッキには入らない。トレントのラストワードで生まれる。編集不可で常に標準定義）
  slime_token: { type: 'follower', name: 'ミニスライム', icon: '🟢', color: '#58a05c', cost: 1, atk: 1, hp: 1, text: 'トレントから生まれた小さなスライム。' },
  // --- スペル（6種） ---
  fireball:  { type: 'spell', name: 'ファイアボール', icon: '🔥', color: '#d84a1f', cost: 2, needsTarget: 'foe', fx: { dmgTarget: 3 }, text: '相手モンスター1体に3ダメージ。' },
  smite:     { type: 'spell', name: 'スマイト', icon: '⚡', color: '#c98f06', cost: 3, fx: { dmgLeader: 4 }, text: '相手リーダーに4ダメージ。' },
  heal:      { type: 'spell', name: 'ヒール', icon: '✨', color: '#b8860b', cost: 2, fx: { healLeader: 4 }, text: 'リーダーを4回復。' },
  powerup:   { type: 'spell', name: 'パワーアップ', icon: '💪', color: '#2478a6', cost: 1, needsTarget: 'own', fx: { buffTarget: [2, 2] }, text: '自分のモンスター1体を+2/+2する。' },
  execution: { type: 'spell', name: '必殺の一撃', icon: '☠️', color: '#444444', cost: 4, needsTarget: 'foe', fx: { destroyTarget: true }, text: '相手モンスター1体を破壊する。' },
  meteor:    { type: 'spell', name: 'メテオ', icon: '☄️', color: '#a0522d', cost: 5, fx: { dmgAllFoe: 3 }, text: '相手モンスター全体に3ダメージ。' },
};

const TOKEN_ID = 'slime_token';

// デッキ構成（30枚）: モンスター23枚＋スペル7枚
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
// - コスト0〜10、モンスターの攻撃0〜15／体力1〜20、
//   効果数値はマイナスも許可し、既存の上限と対称な範囲に丸める：
//   dmgLeader/healLeader/dmgAllFoe −10〜10、draw −3〜3、dmgTarget −15〜15、
//   buffTarget は各 −10〜10。0 の効果キーは落とす。destroyTarget は true のみ。
//   summon は「出るミニスライムの数」1〜5（旧形式の 'slime_token' 文字列は1に読み替える）。
//   grantLastwords は内側の効果をモンスター用ルールで再帰的に検証する（入れ子の付与は不可）。
//   付与はファンファーレ／スペルでのみ許可し、ラストワード内では落とす
//   （破壊時にその場で対象を選ぶことはできないため）。
// - スペルに相手対象の効果（dmgTarget/destroyTarget）と自分のモンスター対象の効果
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
  destroyOwnCountThenDestroyAllFoe: 5, sacrificeOwnDestroyFoe: 5,
  playLimitFoeNextTurn: 9, grantTempOnAttackLeaderDmgWhite: 10,
  healWhiteOwn: 10, bounceFoeAtkAtMost: 15, dmgAllOwn: 10, bounceRandomFoeToDeck: 5, dmgChoiceFoe: 15,
  dmgChoiceOwn: 15, destroyChoiceFoe: 5, bounceChoiceFoeToDeck: 5, tapDebuffChoiceFoe: 5,
};
const FX_BOOL = ['destroyAllFoe', 'destroyAllOther', 'bounceAllFoe', 'bounceAll',
  'bounceOwnAllOther', 'tapAllFoe', 'readyAllOwn', 'rushAllOwn', 'shieldLeader',
  'discardAllHand', 'readySelf', 'destroyAttacker', 'shieldFoeLeader',
  'copyHighestWhiteInHand', 'beautifulWorld', 'halfManaDmgLeader', 'tapAllOwn',
  'readyOtherOwn', 'checkmate', 'tonzura', 'promotionBattle', 'bounceOwnSearchSameCost',
  'drawIfTargetDestroyed', 'bounceOwnTarget', 'bounceTargetToDeck', 'targetAny',
  'destroySelf', 'bounceOnlyIfDeckOdd', 'readySelfOncePerTurn',
  'bounceAllOwnColorTiers', 'bounceTargetMaxCostByHand', 'bothEffects'];
const FX_ARR = { // 配列効果: キー -> 各要素の絶対値上限
  dmgRandomFoe: [15, 5], dmgRandomAll: [15, 5], dmgRandomOwn: [15, 5],
  buffAllOwn: [10, 10], buffAllFoe: [10, 10], buffAllOwnTemp: [10, 10],
  buffRandomOwn: [10, 10, 5, 1], buffRandomFoe: [10, 10, 5, 1],
  buffSelf: [10, 10], buffSelfTemp: [10, 10], loot: [5, 5],
  debuffAttacker: [10, 10], debuffCombatTarget: [10, 10],
  buffSelfByHand: [10, 10], dmgTargetOrLeader: [15, 15], tapBuffTarget: [10, 10],
  buffOtherOwn: [10, 10], debuffChoiceFoe: [10, 10],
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
    const arr = FX_ARR[k].slice(0, Math.min(raw[k].length, FX_ARR[k].length))
      .map((lim, i) => clampInt(raw[k][i], i >= 2 ? 0 : -lim, lim, 0));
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
  if (depth < 5) {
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
  // destroyTarget（プレイ時に対象を選ぶ破壊）はファンファーレ／スペルの最上位でしか
  // 解決できない。条件・選択・遅延などの内側や、ラストワード等のトリガーに書かれた場合は
  // 黙って消さず、解決時に選べる destroyChoiceFoe（相手1体を選んで破壊）に読み替える。
  const convertDestroyTarget = (inner) => {
    if (inner && inner.destroyTarget === true) {
      delete inner.destroyTarget;
      inner.destroyChoiceFoe = Math.max(inner.destroyChoiceFoe || 0, 1);
    }
    return inner;
  };
  // 条件・選択・サーチなどの構造化効果（再帰は深さ制限つき）
  if (depth < 6) {
    for (const k of ['ifDeckEven', 'ifDeckOdd', 'delayedFx', 'ifFoeDidntAttack']) {
      if (raw[k]) { const inner = convertDestroyTarget(sanitizeFx(raw[k], kind, allowGrant, depth + 1)); if (inner) fx[k] = inner; }
    }
    if (raw.ifOwnCountAtLeast && typeof raw.ifOwnCountAtLeast === 'object') {
      const inner = convertDestroyTarget(sanitizeFx(raw.ifOwnCountAtLeast.fx, kind, allowGrant, depth + 1));
      if (inner) fx.ifOwnCountAtLeast = { n: clampInt(raw.ifOwnCountAtLeast.n, 1, 5, 3), fx: inner };
    }
    if (raw.choose && typeof raw.choose === 'object' && Array.isArray(raw.choose.options)) {
      const options = raw.choose.options.slice(0, 4)
        .map(o => convertDestroyTarget(sanitizeFx(o, kind, false, depth + 1))).filter(Boolean);
      if (options.length) fx.choose = { pick: clampInt(raw.choose.pick, 1, options.length, 1), options };
    }
    if (raw.discardChoice && typeof raw.discardChoice === 'object') {
      const dc = raw.discardChoice;
      fx.discardChoice = {
        min: clampInt(dc.min, 0, 9, 0), max: clampInt(dc.max, 0, 9, 9),
        returnToDeck: dc.returnToDeck === true, drawSame: dc.drawSame === true,
      };
      if (dc.perDiscardFx) {
        const inner = sanitizeFx(dc.perDiscardFx, kind, false, depth + 1);
        if (inner) fx.discardChoice.perDiscardFx = inner;
      }
      if (fx.discardChoice.max < fx.discardChoice.min) fx.discardChoice.max = fx.discardChoice.min;
    }
    if (raw.search && typeof raw.search === 'object') {
      fx.search = {
        cost: clampInt(raw.search.cost, 0, 20, 0),
        ...(raw.search.type === 'follower' ? { type: 'follower' } : {}),
        name: typeof raw.search.name === 'string' ? raw.search.name.slice(0, 24) : null,
        to: raw.search.to === 'field' ? 'field' : 'hand',
        count: clampInt(raw.search.count, 1, 3, 1),
      };
    }
    const colorList = (v) => Array.isArray(v) ? v.filter(a => ATTRS.includes(a)).slice(0, 7) : [];
    if (raw.bounceOwnSteal && typeof raw.bounceOwnSteal === 'object') {
      fx.bounceOwnSteal = { bounce: clampInt(raw.bounceOwnSteal.bounce, 0, 5, 2) };
    }
    if (raw.bounceOwnBattleIfColor) fx.bounceOwnBattleIfColor = { colors: colorList(raw.bounceOwnBattleIfColor.colors) };
    if (raw.bounceOwnFoeOrDestroy) fx.bounceOwnFoeOrDestroy = { colors: colorList(raw.bounceOwnFoeOrDestroy.colors) };
    if (raw.gainUnblockableIfBounceColor) fx.gainUnblockableIfBounceColor = { colors: colorList(raw.gainUnblockableIfBounceColor.colors) };
    if (raw.grantAbilitiesAllOwn && typeof raw.grantAbilitiesAllOwn === 'object') {
      const ga = {};
      if (raw.grantAbilitiesAllOwn.onAttack) ga.onAttack = sanitizeFx(raw.grantAbilitiesAllOwn.onAttack, 'follower', false, depth + 1);
      if (raw.grantAbilitiesAllOwn.onCombat) ga.onCombat = sanitizeFx(raw.grantAbilitiesAllOwn.onCombat, 'follower', false, depth + 1);
      if (raw.grantAbilitiesAllOwn.onCombatWin) ga.onCombatWin = sanitizeFx(raw.grantAbilitiesAllOwn.onCombatWin, 'follower', false, depth + 1);
      if (ga.onAttack || ga.onCombat || ga.onCombatWin) fx.grantAbilitiesAllOwn = ga;
    }
    if (raw.drawThenChoice && typeof raw.drawThenChoice === 'object') {
      fx.drawThenChoice = {
        draw: clampInt(raw.drawThenChoice.draw, 0, 5, 0),
        n: clampInt(raw.drawThenChoice.n, 1, 5, 1),
        returnToDeck: raw.drawThenChoice.returnToDeck === true,
      };
    }
    if (raw.summonIfBouncedOwn && typeof raw.summonIfBouncedOwn === 'object' && depth < 3) {
      const def = sanitizeCard(raw.summonIfBouncedOwn.def, null, depth + 1);
      if (def && def.type === 'follower') {
        fx.summonIfBouncedOwn = { def, count: clampInt(raw.summonIfBouncedOwn.count, 1, 5, 1) };
      }
    }
    if (raw.bounceTargetMaxCost && typeof raw.bounceTargetMaxCost === 'object') {
      fx.bounceTargetMaxCost = {
        even: clampInt(raw.bounceTargetMaxCost.even, 0, 20, 20),
        odd: clampInt(raw.bounceTargetMaxCost.odd, 0, 20, 20),
      };
    }
  }
  if (allowGrant && raw.grantLastwords) {
    const inner = sanitizeFx(raw.grantLastwords, 'follower', false, depth + 1);
    if (inner) fx.grantLastwords = inner;
  }
  if (kind === 'spell' || allowGrant) {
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
  } else if (raw.destroyTarget === true) {
    // ラストワード・攻撃時・防御時など、プレイ時に対象を選べない場面の破壊は
    // 解決時に対象を選ぶ destroyChoiceFoe に読み替えて保持する（黙って消さない）。
    fx.destroyChoiceFoe = Math.max(fx.destroyChoiceFoe || 0, 1);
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
  if (fx.dmgAllFoe) out.push(fx.dmgAllFoe > 0 ? `相手モンスター全体に${fx.dmgAllFoe}ダメージ` : `相手モンスター全体を${-fx.dmgAllFoe}回復`);
  if (fx.dmgAllOwn) out.push(`自分のモンスター全体に${fx.dmgAllOwn}ダメージ`);
  if (fx.destroySelf) out.push('このモンスターは破壊される');
  if (fx.readySelfOncePerTurn) out.push('各ターン初めてブロックする時アンタップする');
  if (fx.healAllOwn) out.push(`自分のモンスター全体を${fx.healAllOwn}回復`);
  if (fx.healSelf) out.push(`このモンスターを${fx.healSelf}回復`);
  if (fx.dmgChoiceFoe) out.push(`相手モンスター1体を選んで${fx.dmgChoiceFoe}ダメージ`);
  if (fx.dmgChoiceOwn) out.push(`自分のモンスター1体を選んで${fx.dmgChoiceOwn}ダメージ`);
  if (fx.destroyChoiceFoe) out.push(`相手モンスター${fx.destroyChoiceFoe}体を選んで破壊`);
  if (fx.debuffChoiceFoe) out.push(`相手モンスター1体を選んで${pair(fx.debuffChoiceFoe)}`);
  if (fx.bounceChoiceFoeToDeck) out.push(`相手モンスター${fx.bounceChoiceFoeToDeck}体を選んで山札に戻す`);
  if (fx.tapDebuffChoiceFoe) out.push(`相手モンスター${fx.tapDebuffChoiceFoe}体を選んでタップし、このターン攻撃-3`);
  if (fx.dmgRandomFoe) out.push(`相手モンスターにランダムに${fx.dmgRandomFoe[0]}ダメージを${fx.dmgRandomFoe[1]}回`);
  if (fx.dmgChoiceFoe) out.push(`相手モンスター1体を選んで${fx.dmgChoiceFoe}ダメージ`);
  if (fx.dmgRandomAll) out.push(`場のモンスターにランダムに${fx.dmgRandomAll[0]}ダメージを${fx.dmgRandomAll[1]}回`);
  if (fx.dmgRandomOwn) out.push(`自分のモンスターにランダムに${fx.dmgRandomOwn[0]}ダメージを${fx.dmgRandomOwn[1]}回`);
  if (fx.destroyAllFoe) out.push('相手モンスター全体を破壊');
  if (fx.destroyAllOther) out.push('このモンスター以外のモンスターすべてを破壊');
  if (fx.destroyRandomFoe) out.push(`相手モンスター${fx.destroyRandomFoe}体をランダムに破壊`);
  if (fx.destroyOwnRandom) out.push(`自分のモンスター${fx.destroyOwnRandom}体をランダムに破壊`);
  if (fx.destroyAttacker) out.push('攻撃してきたモンスターを破壊');
  if (fx.bounceAll) out.push('場のモンスターすべてを持ち主の手札に戻す');
  if (fx.bounceAllFoe) out.push('相手モンスター全体を手札に戻す');
  if (fx.bounceOwnAllOther) out.push('自分の他のモンスターすべてを手札に戻す');
  if (fx.bounceRandomFoe) out.push(`相手モンスター${fx.bounceRandomFoe}体をランダムに手札に戻す`);
  if (fx.bounceOwnRandom) out.push(`自分のモンスター${fx.bounceOwnRandom}体をランダムに手札に戻す`);
  if (fx.buffAllOwn) out.push(`自分のモンスター全体を${pair(fx.buffAllOwn)}`);
  if (fx.buffAllOwnTemp) out.push(`このターン、自分のモンスター全体を${pair(fx.buffAllOwnTemp)}`);
  if (fx.buffAllFoe) out.push(`相手モンスター全体を${pair(fx.buffAllFoe)}`);
  if (fx.buffRandomOwn) out.push(`自分のモンスターをランダムに${pair(fx.buffRandomOwn)}を${fx.buffRandomOwn[2] || 1}回`);
  if (fx.buffRandomFoe) out.push(`相手モンスターをランダムに${pair(fx.buffRandomFoe)}を${fx.buffRandomFoe[2] || 1}回`);
  if (fx.buffSelf) out.push(`このモンスターを${pair(fx.buffSelf)}`);
  if (fx.buffSelfTemp) out.push(`このターン、このモンスターを${pair(fx.buffSelfTemp)}`);
  if (fx.debuffAttacker) out.push(`攻撃してきたモンスターを${pair(fx.debuffAttacker)}`);
  if (fx.debuffCombatTarget) out.push(`戦闘相手を${pair(fx.debuffCombatTarget)}`);
  if (fx.setHpAll) out.push(`場のモンスターすべての体力を${fx.setHpAll}にする`);
  if (fx.setHpOwnAll) out.push(`自分のモンスターすべての体力を${fx.setHpOwnAll}にする`);
  if (fx.setHpRandomFoe) out.push(`相手モンスター1体の体力をランダムに${fx.setHpRandomFoe}にする`);
  if (fx.tapAllFoe) out.push('相手モンスター全体をタップ（次のターン攻撃できない）');
  if (fx.tapRandomFoe) out.push(`相手モンスター${fx.tapRandomFoe}体をランダムにタップ`);
  if (fx.readyAllOwn) out.push('自分のモンスターすべてがすぐ攻撃できるようになる');
  if (fx.rushAllOwn) out.push('自分のモンスターすべてに疾走を付与');
  if (fx.readySelf) out.push('このモンスターをアンタップ');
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
  if (fx.grantLastwords) out.push(`自分のモンスター1体に「ラストワード：${describeFx(fx.grantLastwords).join('、')}」を付与`);
  if (fx.dmgTarget) out.push(fx.dmgTarget > 0 ? `対象の相手モンスターに${fx.dmgTarget}ダメージ` : `対象の相手モンスターを${-fx.dmgTarget}回復`);
  if (fx.destroyTarget) out.push('対象の相手モンスターを破壊');
  if (fx.bounceTarget) out.push('対象のモンスターを手札に戻す');
  if (fx.tapTarget) out.push('対象の相手モンスターをタップ');
  if (fx.setHpTarget) out.push(`対象の相手モンスターの体力を${fx.setHpTarget}にする`);
  if (fx.debuffTarget) out.push(`対象の相手モンスターを${pair(fx.debuffTarget)}`);
  if (fx.buffTarget) out.push(`対象の自分のモンスターを${pair(fx.buffTarget)}`);
  if (fx.buffTargetTemp) out.push(`このターン、対象の自分のモンスターを${pair(fx.buffTargetTemp)}`);
  if (fx.ifDeckEven) out.push(`山札が偶数なら：${describeFx(fx.ifDeckEven).join('、')}`);
  if (fx.ifDeckOdd) out.push(`山札が奇数なら：${describeFx(fx.ifDeckOdd).join('、')}`);
  if (fx.ifOwnCountAtLeast) out.push(`自分のモンスターが${fx.ifOwnCountAtLeast.n}体以上なら：${describeFx(fx.ifOwnCountAtLeast.fx).join('、')}`);
  if (fx.ifFoeDidntAttack) out.push(`相手が攻撃しなかったターンなら：${describeFx(fx.ifFoeDidntAttack).join('、')}`);
  if (fx.delayedFx) out.push(`次の自分のターン開始時：${describeFx(fx.delayedFx).join('、')}`);
  if (fx.choose) out.push(`${fx.choose.pick}つ選ぶ：${fx.choose.options.map(o => describeFx(o).join('、')).join(' ／ ')}`);
  if (fx.discardChoice) out.push(fx.discardChoice.returnToDeck
    ? `手札を${fx.discardChoice.max}枚まで山札に戻す` : `手札を選んで捨てる`);
  if (fx.drawThenChoice) out.push(`${fx.drawThenChoice.draw}枚ドローし、手札から${fx.drawThenChoice.n}枚${fx.drawThenChoice.returnToDeck ? '山札に戻す' : '捨てる'}`);
  if (fx.search) out.push(fx.search.name ? `山札から「${fx.search.name}」を${fx.search.to === 'field' ? '場に出す' : '手札に加える'}` : `山札からコスト${fx.search.cost}の${fx.search.type === 'follower' ? 'モンスター' : 'カード'}を${fx.search.to === 'field' ? '場に出す' : '手札に加える'}`);
  if (fx.bounceOwnSteal) out.push(`自分の他のモンスター${fx.bounceOwnSteal.bounce}体を手札に戻し、相手モンスター1体のコントロールを得る`);
  if (fx.bounceOwnBattleIfColor) out.push('自分の他のモンスター1体を手札に戻し、相手モンスター1体を1/1にする（色条件でバトル）');
  if (fx.bounceOwnFoeOrDestroy) out.push('自分のモンスター1体と相手モンスター1体を手札に戻す（色条件で代わりに破壊）');
  if (fx.gainUnblockableIfBounceColor) out.push('自分の他のモンスター1体を手札に戻す（色条件でブロックされない）');
  if (fx.bounceAllOwnColorTiers) out.push('自分のモンスターをすべて手札に戻し、戻した色の数だけ効果を得る');
  if (fx.destroyOwnCountThenDestroyAllFoe) out.push(`自分のモンスター${fx.destroyOwnCountThenDestroyAllFoe}体を破壊したら、相手モンスターを全て破壊`);
  if (fx.sacrificeOwnDestroyFoe) out.push(`自分のモンスター1体を破壊し、相手モンスター${fx.sacrificeOwnDestroyFoe}体を破壊`);
  if (fx.copyHighestWhiteInHand) out.push('手札の最もコストが高い白のカードをコピーする');
  if (fx.beautifulWorld) out.push('各プレイヤーの体力とモンスターの攻守を山札の枚数にする');
  if (fx.playLimitFoeNextTurn) out.push(`次の相手のターン、相手は${fx.playLimitFoeNextTurn}枚までしかプレイできない`);
  if (fx.grantAbilitiesAllOwn) out.push('自分のモンスター全てに能力を付与');
  if (fx.grantTempOnAttackLeaderDmgWhite) out.push(`このターン、白のモンスターは攻撃時リーダーに${fx.grantTempOnAttackLeaderDmgWhite}ダメージ`);
  if (fx.halfManaDmgLeader) out.push('マナを半分破壊し、失った分だけ相手リーダーにダメージ');
  if (fx.buffSelfByHand) out.push(`手札1枚につき${pair(fx.buffSelfByHand)}`);
  if (fx.dmgTargetOrLeader) out.push(`相手リーダーに${fx.dmgTargetOrLeader[0]}ダメージ／モンスター対象なら${fx.dmgTargetOrLeader[1]}ダメージ`);
  if (fx.tapBuffTarget) out.push(`自分のモンスター1体をタップし${pair(fx.tapBuffTarget)}`);
  if (fx.bounceTargetMaxCost) out.push(`コスト${fx.bounceTargetMaxCost.even}以下（山札が奇数なら${fx.bounceTargetMaxCost.odd}以下）のモンスターを山札に戻す`);
  if (fx.bounceTargetMaxCostByHand) out.push(`${fx.bounceOnlyIfDeckOdd ? '山札が奇数なら、' : ''}手札の枚数以下のコストの相手モンスター1体を山札に戻してもよい`);
  if (fx.shieldFoeLeader) out.push('このターン、相手リーダーの体力は減らない');
  if (fx.tapAllOwn) out.push('自分のモンスターはこのターン攻撃できない');
  if (fx.readyOtherOwn) out.push('他の自分のモンスターはすぐ攻撃できる');
  if (fx.buffOtherOwn) out.push(`他の自分のモンスターを${pair(fx.buffOtherOwn)}`);
  if (fx.healWhiteOwn) out.push(`白のモンスターを${fx.healWhiteOwn}回復`);
  if (fx.checkmate) out.push('白のモンスターは+3/+0・体力1・交戦時リーダーに2ダメージ');
  if (fx.tonzura) out.push('自分のモンスター1体を手札に戻し、相手モンスター1体を破壊（色条件でタップ）');
  if (fx.promotionBattle) out.push('自分の白のモンスターと相手モンスターがバトルし、勝てば+1/+2');
  if (fx.bounceOwnSearchSameCost) out.push('自分のモンスター1体を山札に戻し、同じコストのモンスターを場に出す');
  if (fx.bounceFoeAtkAtMost != null) out.push(`攻撃${fx.bounceFoeAtkAtMost}以下のモンスター1体を山札に戻す`);
  if (fx.bounceOwnTarget) out.push('自分のモンスター1体を手札に戻す');
  if (fx.bounceTargetToDeck) out.push('相手モンスター1体を山札に戻す');
  return out;
}

// カード定義全体の効果説明（ツールチップ用）。守護・疾走・各種トリガーも含む。
function describeCard(def) {
  if (!def) return [];
  const out = [];
  if (def.attr) out.push(`${def.attr}属性`);
  if (def.type === 'follower') {
    if (def.ward) out.push('守護：アンタップの間、相手のリーダーへの攻撃はこのモンスターでブロックしなければならない');
    if (def.attackUntapped) out.push('アンタップしているモンスターも攻撃できる');
    if (def.cantBlock) out.push('ブロックできない');
    if (def.rush) out.push('疾走：出したターンから攻撃できる');
    if (def.rushVsFollower) out.push('出したターンからモンスターに攻撃できる');
    if (def.unblockable) out.push('ブロックされない');
    if (def.cantAttackLeader) out.push('リーダーを攻撃できない');
    if (def.cantAttackFollower) out.push('モンスターを攻撃できない');
    if (def.combatImmune) out.push('戦闘では破壊されない');
    if (def.doubleAttack) out.push('1ターンに2回攻撃できる');
    if (def.returnEndTurn) out.push('ターン終了時に手札に戻る');
    if (def.cantBounce) out.push('手札に戻せない');
    if (def.drawOnLeave) out.push('場を離れた時：カードを1枚引く');
    if (def.revive) out.push(`破壊されるとき体力${def.reviveHp || 1}で踏みとどまる（${def.revive}回まで）`);
    for (const t of describeFx(def.fanfare)) out.push(`ファンファーレ：${t}`);
    for (const t of describeFx(def.lastwords)) out.push(`ラストワード：${t}`);
    for (const t of describeFx(def.onAttack)) out.push(`攻撃時：${t}`);
    for (const t of describeFx(def.onCombat)) out.push(`戦闘時：${t}`);
    for (const t of describeFx(def.onAllyAttack)) out.push(`自分のモンスターの攻撃時：${t}`);
    for (const t of describeFx(def.onBlock)) out.push(`防御時：${t}`);
    for (const t of describeFx(def.onCombatWin)) out.push(`戦闘勝利時：${t}`);
    for (const t of describeFx(def.onTurnStart)) out.push(`自分のターン開始時：${t}`);
    for (const t of describeFx(def.onTurnEnd)) out.push(`自分のターン終了時：${t}`);
  } else {
    if (def.type === 'field') {
      out.push('フィールドカード（自分の場に1枚まで）');
      const fieldDesc = {
        rainbow: '自分の手札に戻ったモンスターのコストは1減る（0にはならない）',
        paradise: '自分のマナが破壊された時、デッキから1枚引く',
        seishun: '自分のターン開始時に手札の枚数以下の攻撃力の相手モンスター1体を山札に戻す',
        makenu: '相手のモンスターが体力1になったら破壊する',
        tenshi: '各プレイヤーは自分のターンの初めに、山札2枚墓地へ／自分のモンスター1体破壊／相手にランダム+2/+2を2回、から1つ選ぶ',
        dainidan: '自分の場にモンスターが出たら自分のモンスターに+1/+1する',
      };
      if (fieldDesc[def.fieldKind]) out.push(fieldDesc[def.fieldKind]);
    }
    out.push(...describeFx(def.fx));
  }
  if (def.costReduceByMaxEnergy) out.push('コストはマナ1つにつき1減る');
  if (def.atkByDeck) out.push('山札の枚数が少ないほど攻撃力が上がる');
  if (def.auraOppTurnBuff) out.push(`相手のターン中、自分のモンスターは${def.auraOppTurnBuff[0] >= 0 ? '+' : ''}${def.auraOppTurnBuff[0]}/${def.auraOppTurnBuff[1] >= 0 ? '+' : ''}${def.auraOppTurnBuff[1]}`);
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
const FIELD_KINDS = ['rainbow', 'paradise', 'seishun', 'makenu', 'tenshi', 'dainidan'];
const FOLLOWER_FLAGS = ['ward', 'rush', 'rushVsFollower', 'unblockable',
  'cantAttackLeader', 'cantAttackFollower', 'combatImmune', 'doubleAttack', 'returnEndTurn',
  'attackUntapped', 'cantBlock', 'cantBounce', 'drawOnLeave'];
const TRIGGER_KEYS = ['onAttack', 'onCombat', 'onAllyAttack', 'onBlock', 'onCombatWin', 'onTurnStart', 'onTurnEnd'];

function sanitizeCard(raw, id, depth) {
  depth = depth || 0;
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null;
  const std = id ? CARDS[id] : null;
  const type = (raw.type === 'follower' || raw.type === 'spell' || raw.type === 'field') ? raw.type
    : (std ? std.type : null);
  if (!type) return null;
  // 表記統一: 旧表記「フォロワー」は保存済み・共有カードでも「モンスター」に置換する
  const normTerm = s => s.split('フォロワー').join('モンスター');
  const name = typeof raw.name === 'string' ? normTerm(raw.name.slice(0, 24).trim()) : '';
  if (!name) return null;
  let icon = '';
  if (typeof raw.icon === 'string' && raw.icon.trim()) icon = firstGrapheme(raw.icon.trim());
  if (!icon) icon = std ? std.icon : firstGrapheme(name);
  const color = (typeof raw.color === 'string' && /^#[0-9a-fA-F]{6}$/.test(raw.color))
    ? raw.color : (std ? std.color : '#777777');
  const text = typeof raw.text === 'string' ? normTerm(raw.text.slice(0, 160)) : '';
  const cost = clampInt(raw.cost, 0, 20, std ? std.cost : 2);
  const attr = (ATTRS.includes(raw.attr) || raw.attr === '全') ? raw.attr : null;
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
    if (raw.costReduceByMaxEnergy === true) def.costReduceByMaxEnergy = true;
    if (Array.isArray(raw.atkByDeck)) {
      const tiers = raw.atkByDeck.slice(0, 4)
        .map(t => [clampInt(t && t[0], 0, 30, 0), clampInt(t && t[1], 0, 15, 0)])
        .filter(t => t[1] > 0);
      if (tiers.length) def.atkByDeck = tiers;
    }
    if (Array.isArray(raw.auraOppTurnBuff)) {
      const b = [clampInt(raw.auraOppTurnBuff[0], -10, 10, 0), clampInt(raw.auraOppTurnBuff[1], -10, 10, 0)];
      if (b[0] || b[1]) def.auraOppTurnBuff = b;
    }
    // ファンファーレの対象選択（付与=自軍、ダメージ/弱体化/体力変更=相手、バウンス=どちらか）
    if (fanfare) {
      const condFx = fanfare.ifOwnCountAtLeast ? fanfare.ifOwnCountAtLeast.fx : null;
      if (fanfare.dmgTargetOrLeader || (condFx && condFx.dmgTargetOrLeader)) def.needsTarget = 'foeOrLeader';
      else if (fanfare.dmgTarget || fanfare.destroyTarget || fanfare.debuffTarget || fanfare.setHpTarget || fanfare.tapTarget ||
               (condFx && (condFx.dmgTarget || condFx.debuffTarget || condFx.destroyTarget))) def.needsTarget = 'foe';
      else if (fanfare.bounceTarget) def.needsTarget = 'any';
      else if (fanfare.grantLastwords || fanfare.buffTarget || fanfare.buffTargetTemp) def.needsTarget = 'own';
    }
    return def;
  }
  // スペル／フィールドカード
  const fx = sanitizeFx(raw.fx, 'spell', true, depth) || {};
  const def = { type, name, icon, color, cost, fx, text };
  if (attr) def.attr = attr;
  if (raw.costReduceByMaxEnergy === true) def.costReduceByMaxEnergy = true;
  if (type === 'field' && FIELD_KINDS.includes(raw.fieldKind)) def.fieldKind = raw.fieldKind;
  // 対象要否は効果から決め直す
  if (fx.targetAny) def.needsTarget = 'any';
  else if (fx.dmgTargetOrLeader) def.needsTarget = 'foeOrLeader';
  else if (fx.dmgTarget || fx.destroyTarget || fx.debuffTarget || fx.setHpTarget || fx.tapTarget || fx.promotionBattle || fx.bounceTargetToDeck) def.needsTarget = 'foe';
  else if (fx.bounceTarget || fx.bounceTargetMaxCost) def.needsTarget = 'any';
  else if (fx.buffTarget || fx.buffTargetTemp || fx.grantLastwords || fx.sacrificeOwnDestroyFoe || fx.tapBuffTarget || fx.bounceOwnTarget || fx.bounceOwnSearchSameCost) def.needsTarget = 'own';
  else if (fx.choose) {
    // 選択肢の中に対象を取るものがあれば対象選択も行う（歩く・斜陽）
    for (const o of fx.choose.options) {
      if (o.buffTarget || o.buffTargetTemp) { def.needsTarget = 'own'; break; }
      if (o.dmgTarget || o.destroyTarget || o.debuffTarget || o.setHpTarget || o.tapTarget) { def.needsTarget = 'foe'; break; }
    }
  }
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
    if (!!a.costReduceByMaxEnergy !== !!b.costReduceByMaxEnergy) return false;
    if (JSON.stringify(a.atkByDeck || null) !== JSON.stringify(b.atkByDeck || null)) return false;
    if (JSON.stringify(a.auraOppTurnBuff || null) !== JSON.stringify(b.auraOppTurnBuff || null)) return false;
    if (!sameFx(a.fanfare, b.fanfare) || !sameFx(a.lastwords, b.lastwords)) return false;
    return TRIGGER_KEYS.every(k => sameFx(a[k], b[k]));
  }
  return sameFx(a.fx, b.fx) && (a.fieldKind || null) === (b.fieldKind || null);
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
const START_MAX_ENERGY = 3; // 3コススタート（色混合で減少：2色-1、3色-2…下限1）
// デッキの色数。色なし（attrなし）は数えない。全色（attr='全'）は1色として数える
// （他の色と混ざっている場合は、その色に加えて1色分として数える）。
function deckColorCount(cards, deckList) {
  const colors = new Set();
  let hasAll = false;
  for (const id of deckList || []) {
    const def = cards && cards[id];
    if (!def || !def.attr) continue;
    if (def.attr === '全') hasAll = true;
    else if (ATTRS.includes(def.attr)) colors.add(def.attr);
  }
  return colors.size + (hasAll ? 1 : 0);
}
function startEnergyFor(cards, deckList) {
  const n = deckColorCount(cards, deckList);
  return n <= 1 ? START_MAX_ENERGY : Math.max(1, START_MAX_ENERGY - (n - 1));
}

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
    energy: 0, maxEnergy: 0, turnsStarted: 0,
    deckColors: deckColorCount(lo.cards, lo.deckList),
    startMaxEnergy: startEnergyFor(lo.cards, lo.deckList),
    deck: shuffle(lo.deckList.map(makeCard)), hand: [], discard: [],
    field: [], // モンスター実体 { uid, defId, atk, hp, maxHp, sick, attacked }
    fieldCard: null, // フィールドカード { uid, defId }（自分の場に1枚まで）
    delayed: [], // 次の自分のターン開始時に解決する効果
    playLimit: null, playsThisTurn: 0, // プレイ枚数制限（チェック等）
    attackedThisTurn: false, attackedLastTurn: false,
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
    pendingChoice: null, // { pi, kind } 選択待ち（天使のフィールド効果など）
    pendingQueue: [], // 選択待ちが重なった場合の待ち行列（死亡時対象選択など）
    lastPlay: null, // { who, name, text }
    log: [],
  };
  return g; // 初期手札は先攻決定後（startGame）に配る：先攻4枚・後攻5枚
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
  g.phase = 'playing';
  g.firstPlayer = (firstPlayer === 0 || firstPlayer === 1) ? firstPlayer : (Math.random() < 0.5 ? 0 : 1);
  // 後攻補償：先攻4枚・後攻5枚。先攻1ターン目のドローはなし（後攻5枚と二重補償にしない）
  drawCards(g, g.players[g.firstPlayer], START_HAND, true);
  drawCards(g, g.players[1 - g.firstPlayer], START_HAND + 1, true);
  g.turn = g.firstPlayer;
  addLog(g, `バトル開始！ ${g.players[0].name} vs ${p2.name}`, true);
  addLog(g, `${g.players[g.firstPlayer].name} が先攻、${g.players[1 - g.firstPlayer].name} が後攻`, true);
  startTurn(g, true);
}

// 山札から引く。捨て札の再シャッフルはしない（ドキュメントのLO仕様）。
// 効果ドローでも引けなかったらLOで負け（silent=初期手札配布のみ対象外）。
// 手札上限を超える分は捨て札へ。実際に引けた枚数を返す。
function drawCards(g, p, n, silent) {
  let drawn = 0;
  for (let i = 0; i < n; i++) {
    if (p.deck.length === 0) {
      if (!silent) {
        addLog(g, `${p.name} は山札から引けず、LOで負け`, true);
        p.hp = 0;
        p.lo = true;
      }
      break;
    }
    drawn++;
    const card = p.deck.pop();
    if (p.hand.length >= HAND_LIMIT) {
      p.discard.push(card);
      if (!silent) addLog(g, `${p.name} の手札が上限で ${p.cards[card.defId] ? p.cards[card.defId].name : card.defId} は捨て札に`);
    } else {
      p.hand.push(card);
    }
  }
  return drawn;
}

// ターン開始: エネルギー最大値+1＆全回復、自軍モンスターの召喚酔い・攻撃済みを解除、
// 1ドロー（試合の先手の初ターンのみドローなし）。
function startTurn(g, isFirst) {
  if (g.phase !== 'playing') return;
  const me = g.players[g.turn];
  g.turnCount++;
  me.turnsStarted = (me.turnsStarted || 0) + 1;
  // 3コススタート：最初の自分のターンは最大3、以降ターンごとに+1（上限20）
  me.maxEnergy = me.turnsStarted === 1
    ? Math.max(me.maxEnergy, me.startMaxEnergy || START_MAX_ENERGY)
    : Math.min(MAX_ENERGY_CAP, me.maxEnergy + 1);
  me.energy = me.maxEnergy;
  me.shield = false; // リーダー防御は自分のターン開始で切れる
  me.playsThisTurn = 0;
  me.attackedLastTurn = !!me.attackedThisTurn;
  me.attackedThisTurn = false;
  for (const f of me.field) {
    f.sick = false;
    f.attacksUsed = 0;
    f.tapped = false; // 自分のターン開始時にアンタップ
    f.attacked = false;
  }
  addLog(g, `${me.name} のターン（ターン${Math.ceil(g.turnCount / 2)}）`, true);
  if (!isFirst) {
    // LO：ターン開始時に山札から引けなかったら負け
    if (me.deck.length === 0) {
      addLog(g, `${me.name} はターン開始時に山札から引けず、LOで負け`, true);
      me.hp = 0; me.lo = true;
      checkEnd(g);
      return;
    }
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
  // 遅延効果（アンパッサン等：次の自分のターン開始時）
  if (me.delayed && me.delayed.length) {
    const queue = me.delayed.splice(0, me.delayed.length);
    for (const fx of queue) {
      const parts = resolveFx(g, g.turn, fx, {});
      if (parts.length) addLog(g, `${me.name} の遅延効果： ${parts.join('、')}`);
    }
  }
  // フィールドカード：青春（ターン開始時、手札枚数以下の攻撃力の相手モンスターを山札に戻す）
  if (me.fieldCard) {
    const fdef = me.cards[me.fieldCard.defId];
    if (fdef && fdef.fieldKind === 'seishun') {
      enqueueTargetFx(g, g.turn, 'foe', 1, { bounceToDeck: true }, fdef.name,
        `手札${me.hand.length}枚以下の攻撃力の相手モンスター1体を選んで山札に戻す`,
        { atkAtMost: me.hand.length });
    }
  }
  // フィールドカード：天使（各プレイヤーのターン開始時に選択）
  const tenshi = g.players.some(p => p.fieldCard && p.cards[p.fieldCard.defId] &&
    p.cards[p.fieldCard.defId].fieldKind === 'tenshi');
  if (tenshi && g.phase === 'playing') enqueueChoice(g, { pi: g.turn, kind: 'tenshi' });
  // 相手ターン中オーラ（フィッシャー等）：相手の場のモンスターをこのターン強化
  const foeP2 = g.players[1 - g.turn];
  for (const f of foeP2.field.slice()) {
    const def = foeP2.cards[f.defId];
    if (def && def.auraOppTurnBuff && f.hp > 0) {
      for (const t of aliveField(foeP2)) applyTempBuff(t, def.auraOppTurnBuff[0], def.auraOppTurnBuff[1]);
      addLog(g, `${def.name} のオーラ： 自分のモンスターを強化`);
      break;
    }
  }
  resolveDeaths(g);
  if (checkEnd(g)) return;
  g.lastPlay = null;
}

// 実効コスト（虹のコスト軽減・マナ連動軽減を反映）
function effCost(p, card) {
  const def = p.cards[card.defId];
  if (!def) return 99;
  let c = def.cost + (card.costMod || 0);
  if (def.costReduceByMaxEnergy) c -= p.maxEnergy;
  const min = (card.costMod || 0) < 0 ? 1 : 0; // 虹の軽減では0にならない
  return Math.max(min, c);
}
// 実効攻撃力（山札枚数連動など）
function effAtk(g, pi, f) {
  const p = g.players[pi];
  const def = p.cards[f.defId];
  let atk = f.atk;
  if (def && def.atkByDeck) {
    for (const [maxDeck, bonus] of def.atkByDeck) {
      if (p.deck.length <= maxDeck) { atk += bonus; break; }
    }
  }
  return atk;
}
function attrMatches(def, colors) {
  if (!def || !def.attr) return false;
  if (def.attr === '全') return true; // 全ての色を持つ
  return colors.includes(def.attr);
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
// モンスターを手札に戻す（手札上限を超える場合は捨て札へ）
function bounceFollower(g, ownerPi, f) {
  const p = g.players[ownerPi];
  const i = p.field.indexOf(f);
  if (i < 0) return false;
  const def = p.cards[f.defId];
  if (def && def.cantBounce) return false; // 手札に戻せない（シハイスルジンルイ）
  p.field.splice(i, 1);
  const card = { uid: f.uid, defId: f.defId };
  // フィールドカード「虹」：手札に戻った自分のモンスターのコスト-1（0にはならない）
  if (p.fieldCard && p.cards[p.fieldCard.defId] && p.cards[p.fieldCard.defId].fieldKind === 'rainbow') {
    card.costMod = -1;
  }
  if (p.hand.length >= HAND_LIMIT) p.discard.push(card); else p.hand.push(card);
  if (def && def.drawOnLeave) { drawCards(g, p, 1, false); addLog(g, `${def.name}： 場を離れたので1枚ドロー`); }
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
  onSummonFieldTrigger(g, pi);
  return f;
}

// フィールドカード「第二弾から出す」：自分のモンスターが出るたびランダムな自分のモンスター+1/+1
function onSummonFieldTrigger(g, pi) {
  const me = g.players[pi];
  if (!me.fieldCard) return;
  const fdef = me.cards[me.fieldCard.defId];
  if (!fdef || fdef.fieldKind !== 'dainidan') return;
  const t = randOf(aliveField(me));
  if (t) { applyBuff(t, 1, 1); addLog(g, `${fdef.name}： ${me.cards[t.defId].name} を+1/+1`); }
}

// フィールドカード「古楽園」：自分のマナが破壊されるたび1ドロー
function onManaDestroyed(g, pi, n) {
  const me = g.players[pi];
  if (!n || !me.fieldCard) return;
  const fdef = me.cards[me.fieldCard.defId];
  if (fdef && fdef.fieldKind === 'paradise') {
    drawCards(g, me, n, false);
    addLog(g, `${fdef.name}： マナ破壊で${n}枚ドロー`);
  }
}

// 選択待ちを積む（既に選択待ちがあれば待ち行列へ）。
// choiceId は選択ごとに一意。クライアントが「同じ選択の再送」と
// 「新しい選択」を区別し、モーダルの出し直し判定に使う。
function enqueueChoice(g, choice) {
  if (!g.pendingQueue) g.pendingQueue = [];
  g.choiceSeq = (g.choiceSeq || 0) + 1;
  choice.choiceId = g.choiceSeq;
  if (g.pendingChoice) g.pendingQueue.push(choice);
  else g.pendingChoice = choice;
}
// 次の選択待ちへ進める。対象がいなくなったダメージ選択は不発として飛ばす。
function advanceChoice(g) {
  if (!g.pendingQueue) g.pendingQueue = [];
  g.pendingChoice = g.pendingQueue.shift() || null;
  while (g.pendingChoice && (
    (g.pendingChoice.kind === 'dmgChoiceFoe' &&
      !aliveField(g.players[1 - g.pendingChoice.pi]).length) ||
    (g.pendingChoice.kind === 'targetFx' && !targetFxCandidates(g, g.pendingChoice).length))) {
    g.pendingChoice = g.pendingQueue.shift() || null;
  }
}

// 汎用対象選択（トリガー系の「相手モンスター○体に…」を選べるようにする）
function targetFxCandidates(g, choice) {
  let list;
  if (choice.side === 'any') {
    list = [...aliveField(g.players[choice.pi]), ...aliveField(g.players[1 - choice.pi])];
    if (choice.atkAtMost != null) {
      list = list.filter(f => effAtk(g, g.players[choice.pi].field.includes(f) ? choice.pi : 1 - choice.pi, f) <= choice.atkAtMost);
    }
  } else {
    const ownerPi = choice.side === 'own' ? choice.pi : 1 - choice.pi;
    list = aliveField(g.players[ownerPi]);
    if (choice.atkAtMost != null) list = list.filter(f => effAtk(g, ownerPi, f) <= choice.atkAtMost);
  }
  if (choice.excludeUid != null) list = list.filter(f => f.uid !== choice.excludeUid);
  if (choice.costAtMost != null) {
    list = list.filter(f => {
      const ownerPi = g.players[choice.pi].field.includes(f) ? choice.pi : 1 - choice.pi;
      const d = g.players[ownerPi].cards[f.defId];
      return d && d.cost <= choice.costAtMost;
    });
  }
  if (choice.fx && choice.fx.bounceHand) {
    list = list.filter(f => {
      const ownerPi = g.players[choice.pi].field.includes(f) ? choice.pi : 1 - choice.pi;
      const d = g.players[ownerPi].cards[f.defId];
      return !(d && d.cantBounce);
    });
  }
  return list;
}
function enqueueTargetFx(g, pi, side, n, fx, sourceName, label, opts) {
  const choice = { pi, kind: 'targetFx', side, n, min: (opts && opts.min != null) ? opts.min : Math.min(n, 1),
    fx, sourceName: sourceName || null, label: label || null,
    atkAtMost: opts && opts.atkAtMost != null ? opts.atkAtMost : null,
    costAtMost: opts && opts.costAtMost != null ? opts.costAtMost : null,
    excludeUid: opts && opts.excludeUid != null ? opts.excludeUid : null,
    chain: (opts && opts.chain) || null };
  if (!targetFxCandidates(g, choice).length) return false;
  enqueueChoice(g, choice);
  return true;
}

// 非ターゲット効果（ファンファーレ／ラストワード／対象不要スペル／各種トリガー）の解決。
// ctx: { sourceF: 効果の発生源モンスター, attackerF: 攻撃してきたモンスター,
//        combatTargetF: 戦闘相手モンスター }
// ダメージでモンスターが倒れても、ここでは倒壊処理をせず呼び出し側の resolveDeaths に任せる。
function resolveFx(g, pi, fx, ctx) {
  ctx = ctx || {};
  const me = g.players[pi];
  const foe = g.players[1 - pi];
  const parts = [];
  const nameOf = (p, f) => (p.cards[f.defId] ? p.cards[f.defId].name : f.defId);
  // 山札の偶数／奇数条件は効果解決の開始時点で判定するが、条件付き効果の発動は
  // 本体効果の後に回す。テキスト順（例：ニワカ雨ニモ負ケズ「ランダムダメージ。
  // 山札が奇数なら全体回復」）で回復がダメージより先に解決されると、
  // 満タンのモンスターは回復できずダメージだけ残ってしまうため。
  const deckParity = me.deck.length % 2;
  // ===== 条件・選択・色参照などの構造化効果 =====
  if (fx.ifOwnCountAtLeast && aliveField(me).length >= fx.ifOwnCountAtLeast.n) {
    const inner = { ...fx.ifOwnCountAtLeast.fx };
    delete inner.debuffTarget; delete inner.dmgTargetOrLeader; delete inner.dmgTarget;
    parts.push(...resolveFx(g, pi, inner, ctx));
  }
  if (fx.delayedFx) { me.delayed.push(JSON.parse(JSON.stringify(fx.delayedFx))); parts.push('次の自分のターン開始時に効果'); }
  if (fx.choose) {
    const picks = Array.isArray(ctx.choices) ? [...new Set(ctx.choices)] : [];
    const valid = picks.filter(i => Number.isInteger(i) && fx.choose.options[i]).slice(0, fx.choose.pick);
    const use = valid.length ? valid : fx.choose.options.map((_, i) => i).slice(0, fx.choose.pick);
    for (const i of use) {
      const opt = { ...fx.choose.options[i] };
      delete opt.buffTarget; delete opt.buffTargetTemp; delete opt.setHpTarget;
      delete opt.dmgTarget; delete opt.debuffTarget; delete opt.destroyTarget; delete opt.tapTarget;
      parts.push(...resolveFx(g, pi, opt, ctx));
    }
  }
  if (fx.discardChoice) {
    const dc = fx.discardChoice;
    let uids = Array.isArray(ctx.discardUids) ? ctx.discardUids : [];
    if (!uids.length && dc.min > 0 && me.hand.length) {
      uids = shuffle(me.hand.slice()).slice(0, dc.min).map(c => c.uid);
    }
    let done = 0;
    for (const uid of uids) {
      if (done >= dc.max) break;
      const i = me.hand.findIndex(c => c.uid === uid);
      if (i < 0) continue;
      const [card] = me.hand.splice(i, 1);
      if (dc.returnToDeck) me.deck.push(card); else me.discard.push(card);
      done++;
    }
    if (done) parts.push(dc.returnToDeck ? `手札${done}枚を山札に戻した` : `手札${done}枚を捨てた`);
    if (dc.min > 0 && done < dc.min) return parts; // 捨てられなければ後続効果は不発
    if (dc.perDiscardFx) for (let i = 0; i < done; i++) parts.push(...resolveFx(g, pi, dc.perDiscardFx, ctx));
    if (dc.drawSame && done) { drawCards(g, me, done, false); parts.push(`${done}枚ドロー`); }
  }
  if (fx.search) {
    for (let n = 0; n < fx.search.count; n++) {
      const i = me.deck.findIndex(c => me.cards[c.defId] &&
        (!fx.search.type || me.cards[c.defId].type === fx.search.type) &&
        (fx.search.name ? me.cards[c.defId].name === fx.search.name : me.cards[c.defId].cost === fx.search.cost));
      if (i < 0) { parts.push(`山札にコスト${fx.search.cost}のカードがなかった`); break; }
      const [card] = me.deck.splice(i, 1);
      const def = me.cards[card.defId];
      if (fx.search.to === 'field' && def.type === 'follower' && me.field.length < FIELD_LIMIT) {
        const f = { uid: card.uid, defId: card.defId, atk: def.atk, hp: def.hp, maxHp: def.hp,
          sick: !def.rush, attacked: false, granted: [], revivesUsed: 0, attacksUsed: 0,
          tapped: false, tempAtk: 0, tempHp: 0 };
        me.field.push(f);
        parts.push(`山札から「${def.name}」を場に出した`);
        if (def.fanfare) parts.push(...resolveFx(g, pi, def.fanfare, { sourceF: f }));
        onSummonFieldTrigger(g, pi);
      } else if (me.hand.length < HAND_LIMIT) {
        me.hand.push(card); parts.push(`山札から「${def.name}」を手札に加えた`);
      } else { me.discard.push(card); parts.push(`「${def.name}」は手札上限で捨て札に`); }
    }
  }
  if (fx.bounceOwnSteal) {
    // 自分の他のモンスターを選んで手札に戻し、相手モンスター1体を選んでコントロールを奪う
    const srcName2 = ctx.sourceF ? nameOf(me, ctx.sourceF) : null;
    const ownCands = aliveField(me).filter(f => f !== ctx.sourceF && !(me.cards[f.defId] && me.cards[f.defId].cantBounce));
    if (ownCands.length) {
      enqueueTargetFx(g, pi, 'own', fx.bounceOwnSteal.bounce, { bounceHand: true }, srcName2,
        `手札に戻す自分のモンスター${fx.bounceOwnSteal.bounce}体を選ぶ`,
        { min: Math.min(fx.bounceOwnSteal.bounce, ownCands.length),
          excludeUid: ctx.sourceF ? ctx.sourceF.uid : null,
          chain: { kind: 'ubaiOwn' } });
      parts.push('自分のモンスターを手札に戻し、相手モンスターのコントロールを得る');
    } else if (enqueueTargetFx(g, pi, 'foe', 1, { steal: true }, srcName2,
        'コントロールを得る相手モンスター1体を選ぶ')) {
      parts.push('相手モンスターのコントロールを得る');
    }
  }
  if (fx.bounceOwnBattleIfColor) {
    // 自分の他のモンスター1体と相手モンスター1体をどちらも選ぶ
    const srcName2 = ctx.sourceF ? nameOf(me, ctx.sourceF) : null;
    const ownCands = aliveField(me).filter(f => f !== ctx.sourceF && !(me.cards[f.defId] && me.cards[f.defId].cantBounce));
    if (ownCands.length) {
      enqueueTargetFx(g, pi, 'own', 1, { bounceHand: true }, srcName2,
        '手札に戻す自分のモンスター1体を選ぶ',
        { excludeUid: ctx.sourceF ? ctx.sourceF.uid : null,
          chain: { kind: 'fujinOwn', colors: fx.bounceOwnBattleIfColor.colors,
            sourceUid: ctx.sourceF ? ctx.sourceF.uid : null } });
      parts.push('自分のモンスター1体を手札に戻し、相手モンスター1体を1/1にする');
    }
  }
  if (fx.bounceOwnFoeOrDestroy) {
    // 自分のモンスター1体と相手モンスター1体をどちらも選ぶ。
    // 戻した色が条件に合えば相手は手札に戻す代わりに破壊する。
    const srcName2 = ctx.sourceF ? nameOf(me, ctx.sourceF) : null;
    const ownCands = aliveField(me).filter(f => f !== ctx.sourceF);
    if (ownCands.length) {
      enqueueTargetFx(g, pi, 'own', 1, { bounceHand: true }, srcName2,
        '手札に戻す自分のモンスター1体を選ぶ',
        { excludeUid: ctx.sourceF ? ctx.sourceF.uid : null,
          chain: { kind: 'hoeldogOwn', colors: fx.bounceOwnFoeOrDestroy.colors } });
      parts.push('自分のモンスター1体を手札に戻し、相手モンスター1体を選ぶ');
    } else if (enqueueTargetFx(g, pi, 'foe', 1, { bounceHand: true }, srcName2,
        '手札に戻す相手モンスター1体を選ぶ')) {
      parts.push('相手モンスター1体を手札に戻す');
    }
  }
  if (fx.gainUnblockableIfBounceColor) {
    const srcName2 = ctx.sourceF ? nameOf(me, ctx.sourceF) : null;
    const ownCands = aliveField(me).filter(f => f !== ctx.sourceF && !(me.cards[f.defId] && me.cards[f.defId].cantBounce));
    if (ownCands.length) {
      enqueueTargetFx(g, pi, 'own', 1, { bounceHand: true }, srcName2,
        '手札に戻す自分のモンスター1体を選ぶ',
        { excludeUid: ctx.sourceF ? ctx.sourceF.uid : null,
          chain: { kind: 'vrabbitOwn', colors: fx.gainUnblockableIfBounceColor.colors,
            sourceUid: ctx.sourceF ? ctx.sourceF.uid : null } });
      parts.push('自分のモンスター1体を手札に戻す');
    }
    if (ctx.sourceF) {
      ctx.sourceF.grantedTriggers = ctx.sourceF.grantedTriggers || {};
      (ctx.sourceF.grantedTriggers.onAttack = ctx.sourceF.grantedTriggers.onAttack || []).push({ buffSelf: [1, 0] });
      parts.push('「攻撃時：永続的に+1/+0」を得た');
    }
  }
  if (fx.bounceAllOwnColorTiers) {
    const colors = new Set();
    for (const t of aliveField(me).filter(f => f !== ctx.sourceF)) {
      const def = me.cards[t.defId];
      if (!bounceFollower(g, pi, t)) continue; // 手札に戻せないモンスターは残り、色も数えない
      if (def && def.attr && def.attr !== '全') colors.add(def.attr);
      if (def && def.attr === '全') ATTRS.forEach(a => colors.add(a));
    }
    const n = colors.size;
    parts.push(`自分のモンスターを全て手札に戻した（${n}色）`);
    if (ctx.sourceF && me.field.includes(ctx.sourceF)) {
      // 1色:+1/+1 / 2色:ブロックされない / 3色:アタック時お互いのリーダーに2ダメージ / 4色:スピードアタッカー
      if (n >= 1) { applyBuff(ctx.sourceF, 1, 1); parts.push('+1/+1'); }
      if (n >= 2) { ctx.sourceF.unblockable = true; parts.push('ブロックされなくなった'); }
      if (n >= 3) {
        ctx.sourceF.grantedTriggers = ctx.sourceF.grantedTriggers || {};
        (ctx.sourceF.grantedTriggers.onAttack = ctx.sourceF.grantedTriggers.onAttack || [])
          .push({ dmgLeader: 2, healLeader: -2 });
        parts.push('アタック時お互いのリーダーに2ダメージ');
      }
      if (n >= 4) { ctx.sourceF.sick = false; parts.push('スピードアタッカーを得た'); }
    }
  }
  if (fx.destroyOwnCountThenDestroyAllFoe) {
    const need = fx.destroyOwnCountThenDestroyAllFoe;
    const cands = aliveField(me).filter(f => f !== ctx.sourceF);
    if (cands.length >= need) {
      // 破壊する味方は選べる（選ばなければ効果なし。1〜need-1体だけは選べない）
      enqueueTargetFx(g, pi, 'own', need, { destroy: true, exactOrZero: need },
        ctx.sourceF ? nameOf(me, ctx.sourceF) : null,
        `自分のモンスター${need}体を選んで破壊したら、相手モンスターを全て破壊（選ばないこともできる）`,
        { min: 0, excludeUid: ctx.sourceF ? ctx.sourceF.uid : null,
          chain: { kind: 'bakudanma', need } });
      parts.push(`自分のモンスター${need}体を破壊したら相手モンスターを全て破壊`);
    } else parts.push('自分のモンスターが足りず効果なし');
  }
  if (fx.sacrificeOwnDestroyFoe && ctx.targetF && me.field.includes(ctx.targetF)) {
    ctx.targetF.hp = 0;
    parts.push(`${nameOf(me, ctx.targetF)} を破壊`);
    if (enqueueTargetFx(g, pi, 'foe', fx.sacrificeOwnDestroyFoe, { destroy: true }, null,
        `相手モンスター${fx.sacrificeOwnDestroyFoe}体を選んで破壊`,
        { min: fx.sacrificeOwnDestroyFoe })) {
      parts.push(`相手モンスター${fx.sacrificeOwnDestroyFoe}体を選んで破壊`);
    }
  }
  if (fx.copyHighestWhiteInHand) {
    const whites = me.hand.filter(c => me.cards[c.defId] && attrMatches(me.cards[c.defId], ['白']));
    if (whites.length) {
      const best = whites.reduce((a, b) => (me.cards[b.defId].cost > me.cards[a.defId].cost ? b : a));
      if (me.hand.length < HAND_LIMIT) {
        me.hand.push({ uid: cardUid++, defId: best.defId });
        parts.push(`「${me.cards[best.defId].name}」のコピーを手札に加えた`);
      }
    } else parts.push('手札に白のカードがなかった');
  }
  if (fx.beautifulWorld) {
    for (const p of g.players) {
      const n = p.deck.length;
      p.maxhp = Math.max(p.maxhp, n);
      p.hp = n;
      for (const t of aliveField(p)) { t.atk = n; t.maxHp = Math.max(t.maxHp, n); t.hp = n; }
    }
    parts.push('各プレイヤーの体力とモンスターの攻守をそれぞれの山札の枚数にした');
  }
  if (fx.playLimitFoeNextTurn) {
    foe.playLimit = fx.playLimitFoeNextTurn;
    parts.push(`次の相手のターン、相手は${fx.playLimitFoeNextTurn}枚までしかカードを使えない`);
  }
  if (fx.grantAbilitiesAllOwn) {
    for (const t of aliveField(me)) {
      t.grantedTriggers = t.grantedTriggers || {};
      if (fx.grantAbilitiesAllOwn.onAttack) (t.grantedTriggers.onAttack = t.grantedTriggers.onAttack || []).push(fx.grantAbilitiesAllOwn.onAttack);
      if (fx.grantAbilitiesAllOwn.onCombat) (t.grantedTriggers.onCombat = t.grantedTriggers.onCombat || []).push(fx.grantAbilitiesAllOwn.onCombat);
      if (fx.grantAbilitiesAllOwn.onCombatWin) (t.grantedTriggers.onCombatWin = t.grantedTriggers.onCombatWin || []).push(fx.grantAbilitiesAllOwn.onCombatWin);
    }
    parts.push('自分のモンスター全てに能力を付与');
  }
  if (fx.grantTempOnAttackLeaderDmgWhite) {
    for (const t of aliveField(me)) {
      if (!attrMatches(me.cards[t.defId], ['白'])) continue;
      t.grantedTriggers = t.grantedTriggers || {};
      (t.grantedTriggers.onAttack = t.grantedTriggers.onAttack || []).push({ dmgLeader: fx.grantTempOnAttackLeaderDmgWhite });
      t.tempGranted = true;
    }
    parts.push('このターン、白のモンスターは攻撃時リーダーにダメージ');
  }
  if (fx.halfManaDmgLeader) {
    const half = Math.floor(me.maxEnergy / 2);
    me.maxEnergy -= half;
    me.energy = Math.min(me.energy, me.maxEnergy);
    if (!foe.shield) foe.hp -= half;
    parts.push(`マナを半分（${half}）破壊し、相手リーダーに${half}ダメージ`);
    onManaDestroyed(g, pi, half);
  }
  if (fx.buffSelfByHand && ctx.sourceF && me.field.includes(ctx.sourceF)) {
    const n = me.hand.length;
    applyBuff(ctx.sourceF, fx.buffSelfByHand[0] * n, fx.buffSelfByHand[1] * n);
    parts.push(`手札${n}枚ぶん強化`);
  }
  if (fx.destroySelf && ctx.sourceF) { ctx.sourceF.hp = 0; parts.push('このモンスターは破壊された'); }
  if (fx.dmgAllOwn) { for (const t of aliveField(me)) t.hp -= fx.dmgAllOwn; parts.push(`自分のモンスター全体に${fx.dmgAllOwn}ダメージ`); }
  if (fx.shieldFoeLeader) { foe.shield = true; parts.push('相手リーダーはこのターン体力が減らない'); }
  if (fx.ifFoeDidntAttack && !foe.attackedThisTurn) { // 自分のターン中、相手の直前ターンの攻撃有無
    parts.push(...resolveFx(g, pi, fx.ifFoeDidntAttack, ctx));
  } else if (fx.ifFoeDidntAttack) parts.push('相手が攻撃していたため効果なし');
  if (fx.drawThenChoice) {
    drawCards(g, me, fx.drawThenChoice.draw, false);
    parts.push(`${fx.drawThenChoice.draw}枚ドロー`);
    enqueueChoice(g, { pi, kind: fx.drawThenChoice.returnToDeck ? 'returnToDeck' : 'discardFromHand', n: fx.drawThenChoice.n });
  }
  if (fx.tapAllOwn) { for (const t of aliveField(me)) { t.tapped = true; t.attacked = true; } parts.push('自分のモンスターはこのターン攻撃できない'); }
  if (fx.readyOtherOwn) {
    for (const t of aliveField(me)) if (t !== ctx.sourceF) { t.sick = false; t.attacked = false; t.tapped = false; }
    parts.push('他の自分のモンスターはすぐ攻撃できる');
  }
  if (fx.buffOtherOwn) {
    for (const t of aliveField(me)) if (t !== ctx.sourceF) applyBuff(t, fx.buffOtherOwn[0], fx.buffOtherOwn[1]);
    parts.push('他の自分のモンスターを強化');
  }
  if (fx.healWhiteOwn) {
    for (const t of aliveField(me)) {
      if (attrMatches(me.cards[t.defId], ['白'])) t.hp = Math.min(t.maxHp, t.hp + fx.healWhiteOwn);
    }
    parts.push(`白のモンスターを${fx.healWhiteOwn}回復`);
  }
  if (fx.checkmate) {
    for (const t of aliveField(me)) {
      if (!attrMatches(me.cards[t.defId], ['白'])) continue;
      applyTempBuff(t, 3, 0);
      t.hp = 1;
      t.grantedTriggers = t.grantedTriggers || {};
      (t.grantedTriggers.onCombat = t.grantedTriggers.onCombat || []).push({ dmgLeader: 2 });
      t.tempGranted = true;
    }
    parts.push('白のモンスターは+3/+0・体力1・交戦時リーダーに2ダメージ');
  }
  if (fx.tonzura) {
    // 自分のモンスター1体を手札に戻し、相手モンスター1体を破壊する（どちらも選ぶ）。
    // 戻した色が白か黄なら、さらに相手モンスター1体をタップする（選ぶ）。
    const srcName2 = ctx.sourceF ? nameOf(me, ctx.sourceF) : null;
    const ownCands = aliveField(me).filter(f => f !== ctx.sourceF);
    if (ownCands.length) {
      enqueueTargetFx(g, pi, 'own', 1, { bounceHand: true }, srcName2,
        '手札に戻す自分のモンスター1体を選ぶ',
        { excludeUid: ctx.sourceF ? ctx.sourceF.uid : null,
          chain: { kind: 'tonzuraOwn' } });
      parts.push('自分のモンスター1体を手札に戻し、相手モンスター1体を破壊');
    } else if (enqueueTargetFx(g, pi, 'foe', 1, { destroy: true }, srcName2,
        '破壊する相手モンスター1体を選ぶ',
        { chain: { kind: 'tonzuraDestroy', matched: false } })) {
      parts.push('相手モンスター1体を破壊');
    }
  }
  if (fx.promotionBattle && ctx.targetF && foe.field.includes(ctx.targetF)) {
    const whites = aliveField(me).filter(f => attrMatches(me.cards[f.defId], ['白']));
    const ownT = whites.sort((a, b) => effAtk(g, pi, b) - effAtk(g, pi, a))[0];
    if (ownT) {
      ctx.targetF.hp -= effAtk(g, pi, ownT);
      ownT.hp -= effAtk(g, 1 - pi, ctx.targetF);
      parts.push(`${nameOf(me, ownT)} と ${nameOf(foe, ctx.targetF)} がバトルした`);
      if (ctx.targetF.hp <= 0 && ownT.hp > 0) { applyBuff(ownT, 1, 2); parts.push(`${nameOf(me, ownT)} を+1/+2`); }
    } else parts.push('白のモンスターがいなかった');
  }
  if (fx.bounceOwnSearchSameCost && ctx.targetF && me.field.includes(ctx.targetF)) {
    const cost = me.cards[ctx.targetF.defId].cost;
    const i = me.field.indexOf(ctx.targetF);
    me.field.splice(i, 1);
    me.deck.push({ uid: ctx.targetF.uid, defId: ctx.targetF.defId });
    parts.push(`${nameOf(me, ctx.targetF)} を山札に戻した`);
    parts.push(...resolveFx(g, pi, { search: { cost, to: 'field', count: 1, type: 'follower' } }, ctx));
  }
  if (fx.bounceRandomFoeToDeck) {
    const cands = aliveField(foe);
    for (let n = 0; n < fx.bounceRandomFoeToDeck && cands.length; n++) {
      const t = randOf(cands); cands.splice(cands.indexOf(t), 1);
      foe.field.splice(foe.field.indexOf(t), 1);
      foe.deck.push({ uid: t.uid, defId: t.defId });
      parts.push(`${nameOf(foe, t)} を山札に戻した`);
    }
  }
  if (fx.bounceFoeAtkAtMost != null) {
    if (enqueueTargetFx(g, pi, 'any', 1, { bounceToDeck: true },
        ctx.sourceF ? nameOf(me, ctx.sourceF) : null,
        `攻撃${fx.bounceFoeAtkAtMost}以下のモンスター1体を選んで山札に戻す（選ばなくてもよい）`,
        { atkAtMost: fx.bounceFoeAtkAtMost, min: 0, excludeUid: ctx.sourceF ? ctx.sourceF.uid : null })) {
      parts.push(`攻撃${fx.bounceFoeAtkAtMost}以下のモンスター1体を山札に戻してもよい`);
    }
  }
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
      if (foe.field.length) parts.push(`相手モンスター全体に ${fx.dmgAllFoe} ダメージ`);
    } else {
      // マイナスは相手全体回復。倒れたモンスターは蘇らせない。
      const targets = aliveField(foe);
      for (const f of targets) f.hp = Math.min(f.maxHp, f.hp - fx.dmgAllFoe);
      if (targets.length) parts.push(`相手モンスター全体を ${-fx.dmgAllFoe} 回復`);
    }
  }
  if (fx.healAllOwn) {
    // 回復は生きているモンスターだけ（ダメージで倒れたモンスターを回復で蘇らせない）。
    // 最大体力を超えない。マイナスは全体ダメージとして扱う。
    const targets = aliveField(me);
    for (const f of targets) f.hp = Math.min(f.maxHp, f.hp + fx.healAllOwn);
    if (targets.length) parts.push(fx.healAllOwn > 0
      ? `自分のモンスター全体を ${fx.healAllOwn} 回復`
      : `自分のモンスター全体に ${-fx.healAllOwn} ダメージ`);
  }
  if (fx.healSelf && ctx.sourceF && ctx.sourceF.hp > 0) {
    ctx.sourceF.hp = Math.min(ctx.sourceF.maxHp, ctx.sourceF.hp + fx.healSelf);
    parts.push(fx.healSelf > 0
      ? `${nameOf(me, ctx.sourceF)} を ${fx.healSelf} 回復`
      : `${nameOf(me, ctx.sourceF)} に ${-fx.healSelf} ダメージ`);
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
  randDmg(() => aliveField(foe), fx.dmgRandomFoe, '相手モンスター');
  if (fx.dmgChoiceFoe) {
    // テキストが「相手のモンスター1体に○ダメージ」のトリガー効果（幼生ゴーマの死亡時など）。
    // ランダムではなく、効果の持ち主が対象を選ぶ選択待ちにする。対象不在なら不発。
    if (aliveField(foe).length) {
      enqueueChoice(g, { pi, kind: 'dmgChoiceFoe', amount: fx.dmgChoiceFoe,
        sourceName: ctx.sourceF ? nameOf(me, ctx.sourceF) : null });
      parts.push(`相手モンスター1体を選んで${fx.dmgChoiceFoe}ダメージ`);
    }
  }
  const srcName = ctx.sourceF ? nameOf(me, ctx.sourceF) : null;
  if (fx.dmgChoiceOwn && enqueueTargetFx(g, pi, 'own', 1, { dmg: fx.dmgChoiceOwn }, srcName,
      `自分のモンスター1体を選んで${fx.dmgChoiceOwn}ダメージ`)) {
    parts.push(`自分のモンスター1体を選んで${fx.dmgChoiceOwn}ダメージ`);
  }
  if (fx.destroyChoiceFoe && enqueueTargetFx(g, pi, 'foe', fx.destroyChoiceFoe, { destroy: true }, srcName,
      `相手モンスター${fx.destroyChoiceFoe}体を選んで破壊`)) {
    parts.push(`相手モンスター${fx.destroyChoiceFoe}体を選んで破壊`);
  }
  if (fx.debuffChoiceFoe && enqueueTargetFx(g, pi, 'foe', 1, { debuff: fx.debuffChoiceFoe }, srcName,
      '相手モンスター1体を選んで弱体化')) {
    parts.push('相手モンスター1体を選んで弱体化');
  }
  if (fx.bounceChoiceFoeToDeck && enqueueTargetFx(g, pi, 'foe', fx.bounceChoiceFoeToDeck, { bounceToDeck: true }, srcName,
      `相手モンスター${fx.bounceChoiceFoeToDeck}体を選んで山札に戻す`)) {
    parts.push(`相手モンスター${fx.bounceChoiceFoeToDeck}体を選んで山札に戻す`);
  }
  if (fx.tapDebuffChoiceFoe && enqueueTargetFx(g, pi, 'foe', fx.tapDebuffChoiceFoe, { tapDebuff: [-3, 0] }, srcName,
      `相手モンスター${fx.tapDebuffChoiceFoe}体を選んでタップし、このターン攻撃-3`)) {
    parts.push(`相手モンスター${fx.tapDebuffChoiceFoe}体を選んでタップ`);
  }
  randDmg(() => aliveField(me), fx.dmgRandomOwn, '自分のモンスター');
  randDmg(() => aliveField(me).concat(aliveField(foe)), fx.dmgRandomAll, '場のモンスター');
  if (fx.destroyAllFoe && foe.field.length) {
    for (const f of foe.field) f.hp = 0;
    parts.push('相手モンスター全体を破壊');
  }
  if (fx.destroyAllOther) {
    let n = 0;
    for (const p of g.players) for (const f of p.field) {
      if (f !== ctx.sourceF && f.hp > 0) { f.hp = 0; n++; }
    }
    if (n) parts.push(`他のモンスター${n}体を破壊`);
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
  randDestroy(foe, fx.destroyRandomFoe, false, '相手モンスター');
  randDestroy(me, fx.destroyOwnRandom, true, '自分のモンスター');
  if (fx.destroyAttacker && ctx.attackerF) {
    ctx.attackerF.hp = 0;
    parts.push(`${nameOf(foe, ctx.attackerF)} を破壊`);
  }
  const bounceList = (ownerPi, list, label) => {
    let n = 0;
    for (const f of list.slice()) if (bounceFollower(g, ownerPi, f)) n++;
    if (n) parts.push(`${label}${n}体を手札に戻した`);
  };
  if (fx.bounceAll) { bounceList(pi, me.field, '自分のモンスター'); bounceList(1 - pi, foe.field, '相手モンスター'); }
  if (fx.bounceAllFoe) bounceList(1 - pi, foe.field, '相手モンスター');
  if (fx.bounceOwnAllOther) bounceList(pi, me.field.filter(f => f !== ctx.sourceF), '自分の他のモンスター');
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
  randBounce(1 - pi, fx.bounceRandomFoe, false, '相手モンスター');
  randBounce(pi, fx.bounceOwnRandom, true, '自分のモンスター');
  const buffList = (list, spec, temp, label) => {
    if (!spec || !list.length) return;
    for (const f of list) (temp ? applyTempBuff : applyBuff)(f, spec[0], spec[1]);
    const sgn = (n) => (n > 0 ? `+${n}` : `${n}`);
    parts.push(`${label}を ${sgn(spec[0])}/${sgn(spec[1])}`);
  };
  buffList(me.field, fx.buffAllOwn, false, '自分のモンスター全体');
  buffList(me.field, fx.buffAllOwnTemp, true, 'このターン自分のモンスター全体');
  buffList(foe.field, fx.buffAllFoe, false, '相手モンスター全体');
  const randBuff = (p, spec, label) => {
    if (!spec) return;
    let n = 0;
    const pool = aliveField(p);
    for (let i = 0; i < (spec[2] || 1); i++) {
      const t = randOf(spec[3] ? pool : aliveField(p)); // spec[3]=1 は重複なし（○体に）
      if (!t) break;
      if (spec[3]) pool.splice(pool.indexOf(t), 1);
      applyBuff(t, spec[0], spec[1]); n++;
    }
    if (n) {
      const sgn = (v) => (v > 0 ? `+${v}` : `${v}`);
      parts.push(`${label}をランダムに ${sgn(spec[0])}/${sgn(spec[1])}×${n}`);
    }
  };
  randBuff(me, fx.buffRandomOwn, '自分のモンスター');
  randBuff(foe, fx.buffRandomFoe, '相手モンスター');
  if (fx.buffSelf && ctx.sourceF) { applyBuff(ctx.sourceF, fx.buffSelf[0], fx.buffSelf[1]); parts.push(`${nameOf(me, ctx.sourceF)} を強化`); }
  if (fx.buffSelfTemp && ctx.sourceF) { applyTempBuff(ctx.sourceF, fx.buffSelfTemp[0], fx.buffSelfTemp[1]); parts.push(`このターン ${nameOf(me, ctx.sourceF)} を強化`); }
  if (fx.debuffAttacker && ctx.attackerF) { applyBuff(ctx.attackerF, fx.debuffAttacker[0], fx.debuffAttacker[1]); parts.push(`${nameOf(foe, ctx.attackerF)} を弱体化`); }
  if (fx.debuffCombatTarget && ctx.combatTargetF) { applyBuff(ctx.combatTargetF, fx.debuffCombatTarget[0], fx.debuffCombatTarget[1]); parts.push(`${nameOf(foe, ctx.combatTargetF)} を弱体化`); }
  const setHp = (f, n) => { f.maxHp = Math.max(f.maxHp, n); f.hp = n; };
  if (fx.setHpAll) { for (const p of g.players) for (const f of p.field) setHp(f, fx.setHpAll); parts.push(`場のモンスターすべての体力を${fx.setHpAll}にした`); }
  if (fx.setHpOwnAll) { for (const f of me.field) setHp(f, fx.setHpOwnAll); if (me.field.length) parts.push(`自分のモンスターすべての体力を${fx.setHpOwnAll}にした`); }
  if (fx.setHpRandomFoe) {
    const t = randOf(aliveField(foe));
    if (t) { setHp(t, fx.setHpRandomFoe); parts.push(`${nameOf(foe, t)} の体力を${fx.setHpRandomFoe}にした`); }
  }
  if (fx.tapAllFoe && foe.field.length) {
    for (const f of foe.field) { f.tapped = true; f.attacked = true; }
    parts.push('相手モンスター全体をタップ');
  }
  if (fx.tapRandomFoe) {
    let n = 0;
    for (let i = 0; i < fx.tapRandomFoe; i++) {
      const pool = aliveField(foe).filter(f => !f.tapped);
      const t = randOf(pool);
      if (!t) break;
      t.tapped = true; t.attacked = true; n++;
    }
    if (n) parts.push(`相手モンスター${n}体をタップ`);
  }
  if (fx.readyAllOwn || fx.rushAllOwn) {
    for (const f of me.field) { f.sick = false; f.attacked = false; f.attacksUsed = 0; f.tapped = false; }
    if (me.field.length) parts.push('自分のモンスターすべてが攻撃できるようになった');
  }
  if (fx.readySelfOncePerTurn && ctx.sourceF && ctx.sourceF._readyBlockTurn !== g.turnCount) {
    ctx.sourceF._readyBlockTurn = g.turnCount;
    ctx.sourceF.attacked = false; ctx.sourceF.sick = false; ctx.sourceF.attacksUsed = 0; ctx.sourceF.tapped = false;
    parts.push(`${nameOf(me, ctx.sourceF)} をアンタップ`);
  }
  if (fx.readySelf && ctx.sourceF) {
    ctx.sourceF.attacked = false; ctx.sourceF.sick = false; ctx.sourceF.attacksUsed = 0; ctx.sourceF.tapped = false;
    parts.push(`${nameOf(me, ctx.sourceF)} をアンタップ`);
  }
  if (fx.gainMaxEnergy) {
    me.maxEnergy = Math.min(MAX_ENERGY_CAP, me.maxEnergy + fx.gainMaxEnergy);
    me.energy = Math.min(me.maxEnergy, me.energy + fx.gainMaxEnergy);
    parts.push(`エネルギーの最大値が${me.maxEnergy}になった`);
  }
  if (fx.loseMaxEnergy) {
    const beforeMax = me.maxEnergy;
    me.maxEnergy = Math.max(0, me.maxEnergy - fx.loseMaxEnergy);
    me.energy = Math.min(me.energy, me.maxEnergy);
    parts.push(`エネルギーの最大値が${me.maxEnergy}になった`);
    onManaDestroyed(g, pi, beforeMax - me.maxEnergy);
  }
  if (fx.gainEnergy) { me.energy = Math.min(me.maxEnergy, me.energy + fx.gainEnergy); parts.push(`エネルギーを${fx.gainEnergy}回復`); }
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
  if (fx.bounceTargetMaxCostByHand) {
    // 海の幽霊：ドロー後の山札の偶奇と手札枚数で判定し、対象を選ぶ
    if (!fx.bounceOnlyIfDeckOdd || me.deck.length % 2 === 1) {
      if (enqueueTargetFx(g, pi, 'any', 1, { bounceToDeck: true }, null,
          `手札${me.hand.length}枚以下のコストのモンスター1体を選んで山札に戻す（選ばなくてもよい）`,
          { min: 0, costAtMost: me.hand.length })) {
        parts.push('手札の枚数以下のコストのモンスター1体を山札に戻してもよい');
      }
    }
  }
  // 山札偶数／奇数の条件付き効果は本体効果の後に発動（判定は開始時点の枚数）。
  if (fx.ifDeckEven && deckParity === 0) parts.push(...resolveFx(g, pi, fx.ifDeckEven, ctx));
  if (fx.ifDeckOdd && deckParity === 1) parts.push(...resolveFx(g, pi, fx.ifDeckOdd, ctx));
  return parts;
}

// 対象モンスターにラストワード効果を付与する。付与は場を離れるまで有効で、
// 複数の付与が重なってもよい（破壊時にすべて発動する）。
function applyGrant(targetF, grantFx) {
  if (!targetF || !grantFx) return;
  if (!Array.isArray(targetF.granted)) targetF.granted = [];
  targetF.granted.push(JSON.parse(JSON.stringify(grantFx)));
}

// 効果1つ分が取る対象の側（'own'|'foe'|'any'|null）
function fxTargetSide(fx) {
  if (!fx) return null;
  if (fx.targetAny || fx.bounceTarget || fx.bounceTargetMaxCost) return 'any';
  if (fx.dmgTarget || fx.destroyTarget || fx.debuffTarget || fx.setHpTarget || fx.tapTarget ||
      fx.promotionBattle || fx.bounceTargetToDeck) return 'foe';
  if (fx.buffTarget || fx.buffTargetTemp || fx.grantLastwords || fx.sacrificeOwnDestroyFoe ||
      fx.tapBuffTarget || fx.bounceOwnTarget || fx.bounceOwnSearchSameCost) return 'own';
  return null;
}
// 選択式効果で、実際に選んだ選択肢が要求する対象の側。
// 対象を取る選択肢を選んでいなければ null（歩くのドロー側など、対象なしで発動できる）。
function chosenTargetSide(def, choices) {
  const fx = def && (def.type === 'follower' ? def.fanfare : def.fx);
  if (!fx || !fx.choose) return null;
  const picks = Array.isArray(choices) && choices.length
    ? choices : fx.choose.options.map((_, i) => i).slice(0, fx.choose.pick);
  for (const i of picks) {
    const side = fxTargetSide(fx.choose.options[i]);
    if (side) return side;
  }
  return null;
}

// カードの対象選択が「任意」かどうか（付与だけが対象を取る効果の場合）。
// 任意なら、対象を選ばなくてもカードは使える（付与だけが発動しない）。
function isTargetOptional(def) {
  if (!def) return false;
  if (def.type === 'follower') return !!def.needsTarget; // ファンファーレ対象は任意（いなければ不発）
  const fx = def.fx || {};
  if (fx.bothEffects) return true; // 二段効果は両方発動（対象不在でも他方は発動）
  if (fx.bounceOnlyIfDeckOdd) return true;
  // 選択式：対象不要の選択肢だけで pick 数を満たせるなら対象は任意
  // （歩く・斜陽は場に対象がいなくてもドロー側を選んで使える）
  if (fx.choose) {
    const free = fx.choose.options.filter(o => !fxTargetSide(o)).length;
    if (free >= fx.choose.pick) return true;
  }
  return !!fx.grantLastwords && !fx.dmgTarget && !fx.destroyTarget && !fx.buffTarget && !fx.buffTargetTemp && !fx.debuffTarget && !fx.setHpTarget && !fx.tapTarget && !fx.bounceTarget;
}

// 体力0以下のモンスターを場から墓地へ送り、ラストワードを解決する。
// ラストワードで新たな破壊が起きてもよいよう、無くなるまで繰り返す。
function resolveDeaths(g) {
  let guard = 0;
  while (guard++ < 20) {
    // フィールドカード「負け犬の遠吠え」：相手モンスターの体力が1になったら破壊する
    g.players.forEach((p, pi) => {
      if (!p.fieldCard) return;
      const fdef = p.cards[p.fieldCard.defId];
      if (!fdef || fdef.fieldKind !== 'makenu') return;
      for (const t of g.players[1 - pi].field) {
        if (t.hp === 1) { t.hp = 0; addLog(g, `${fdef.name}： ${g.players[1 - pi].cards[t.defId].name} を破壊`); }
      }
    });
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
// target: ターゲットを取るスペルのみ { side: 'foe' | 'own', uid }（対象モンスターの uid）
function playCard(g, pi, handIndex, target) {
  if (g.phase !== 'playing') return { error: 'ゲームが始まっていません' };
  if (pi !== g.turn) return { error: '相手のターンです' };
  const me = g.players[pi];
  const foe = g.players[1 - pi];
  const card = me.hand[handIndex];
  if (!card) return { error: 'そのカードはありません' };
  const def = me.cards[card.defId];
  if (!def) return { error: 'そのカードはありません' };
  if (g.pendingChoice) return { error: '先に選択をしてください' };
  if (me.playLimit != null && me.playsThisTurn >= me.playLimit) {
    return { error: `このターンは${me.playLimit}枚までしかカードを使えません` };
  }
  const cost = effCost(me, card);
  if (cost > me.energy) return { error: 'エネルギーが足りません' };
  const extra = (target && typeof target === 'object') ? target : {};

  if (def.type === 'follower') {
    if (me.field.length >= FIELD_LIMIT) return { error: '場が満員です（最大5体）' };
    // ファンファーレの付与：対象は「出す前に場にいる」自軍モンスター（自分自身は対象にできない）。
    // 対象の指定は任意で、指定がなければ付与だけ発動しない。
    const grantFx = def.fanfare && def.fanfare.grantLastwords;
    let grantTargetF = null;
    let fanfareTargetF = null;
    let fanfareTargetLeader = false;
    if (target && target.side === 'leader') {
      if (def.needsTarget !== 'foeOrLeader') return { error: '対象を選んでください' };
      fanfareTargetLeader = true;
    } else if (target && target.uid != null) {
      if ((def.needsTarget === 'foe' || def.needsTarget === 'foeOrLeader') && target.side !== 'foe') return { error: '相手のモンスターを選んでください' };
      if (def.needsTarget === 'own' && target.side !== 'own') return { error: '自分のモンスターを選んでください' };
      const owner = target.side === 'foe' ? foe : me;
      fanfareTargetF = owner.field.find(f => f.uid === target.uid) || null;
      if (!fanfareTargetF) return { error: '対象のモンスターがいません' };
      if (def.fanfare && def.fanfare.bounceTarget && owner.cards[fanfareTargetF.defId].cantBounce) {
        return { error: 'そのモンスターは手札に戻せません' };
      }
      if (grantFx && target.side === 'own') grantTargetF = fanfareTargetF;
    }
    me.energy -= cost;
    me.playsThisTurn++;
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
      // ファンファーレの対象効果（対象が選ばれていれば適用、なければ不発）
      const fx = def.fanfare;
      const tParts = [];
      if (fanfareTargetF) {
        const tOwner = target.side === 'foe' ? foe : me;
        const tDef = tOwner.cards[fanfareTargetF.defId];
        if (fx.dmgTarget) { fanfareTargetF.hp -= fx.dmgTarget; tParts.push(`${tDef.name} に ${fx.dmgTarget} ダメージ`); }
        if (fx.destroyTarget) { fanfareTargetF.hp = 0; tParts.push(`${tDef.name} を破壊`); }
        if (fx.debuffTarget) { applyBuff(fanfareTargetF, fx.debuffTarget[0], fx.debuffTarget[1]); tParts.push(`${tDef.name} を弱体化`); }
        if (fx.setHpTarget) { fanfareTargetF.maxHp = Math.max(fanfareTargetF.maxHp, fx.setHpTarget); fanfareTargetF.hp = fx.setHpTarget; tParts.push(`${tDef.name} の体力を${fx.setHpTarget}にした`); }
        if (fx.tapTarget) { fanfareTargetF.tapped = true; fanfareTargetF.attacked = true; tParts.push(`${tDef.name} をタップ`); }
        if (fx.buffTarget) { applyBuff(fanfareTargetF, fx.buffTarget[0], fx.buffTarget[1]); tParts.push(`${tDef.name} を強化`); }
        if (fx.bounceTarget) { bounceFollower(g, target.side === 'foe' ? 1 - pi : pi, fanfareTargetF); tParts.push(`${tDef.name} を手札に戻した`); }
      }
      // 条件付き対象効果（カトレア・エルマ）
      const condFx = fx.ifOwnCountAtLeast && aliveField(me).length >= fx.ifOwnCountAtLeast.n
        ? fx.ifOwnCountAtLeast.fx : null;
      if (condFx) {
        if (condFx.debuffTarget && fanfareTargetF) {
          applyBuff(fanfareTargetF, condFx.debuffTarget[0], condFx.debuffTarget[1]);
          tParts.push(`${foe.cards[fanfareTargetF.defId].name} を弱体化`);
        }
        if (condFx.dmgTargetOrLeader) {
          if (fanfareTargetLeader) { if (!foe.shield) foe.hp -= condFx.dmgTargetOrLeader[0]; tParts.push(`相手リーダーに ${condFx.dmgTargetOrLeader[0]} ダメージ`); }
          else if (fanfareTargetF) { fanfareTargetF.hp -= condFx.dmgTargetOrLeader[1]; tParts.push(`${foe.cards[fanfareTargetF.defId].name} に ${condFx.dmgTargetOrLeader[1]} ダメージ`); }
        }
        if (condFx.dmgTarget && fanfareTargetF) { fanfareTargetF.hp -= condFx.dmgTarget; tParts.push('ダメージ'); }
      }
      if (fx.drawIfTargetDestroyed && fanfareTargetF && fanfareTargetF.hp <= 0) {
        drawCards(g, me, 1, false);
        tParts.push('破壊したので1枚ドロー');
      }
      const parts = resolveFx(g, pi, fx, {
        sourceF: f, targetF: fanfareTargetF,
        choices: extra.choices, discardUids: extra.discardUids,
      });
      const all = [...tParts, ...parts];
      if (all.length) addLog(g, `${def.name} のファンファーレ： ${all.join('、')}`);
    }
    onSummonFieldTrigger(g, pi);
    if (grantFx && grantTargetF) {
      applyGrant(grantTargetF, grantFx);
      const tDef = me.cards[grantTargetF.defId];
      addLog(g, `${def.name} のファンファーレ： ${tDef.name} に「ラストワード：${describeFx(grantFx).join('、')}」を付与`);
    }
  } else if (def.type === 'field') {
    // フィールドカード：自分の場に1枚まで。既存のフィールドは捨て札へ
    me.energy -= cost;
    me.playsThisTurn++;
    me.hand.splice(handIndex, 1);
    if (me.fieldCard) {
      me.discard.push(me.fieldCard);
      addLog(g, `${me.cards[me.fieldCard.defId].name} は捨て札に送られた`);
    }
    me.fieldCard = card;
    g.lastPlay = { who: me.name, name: def.name, text: def.text };
    addLog(g, `${me.name} はフィールド「${def.name}」を出した`);
    if (def.fx && Object.keys(def.fx).length) {
      const parts = resolveFx(g, pi, def.fx, { choices: extra.choices, discardUids: extra.discardUids });
      if (parts.length) addLog(g, `${def.name}： ${parts.join('、')}`);
    }
  } else {
    // スペル
    let targetF = null;
    let targetLeader = false;
    // 選択式（歩く・斜陽）：対象を取る選択肢を選んだときだけ対象が必須。
    // ドロー側だけを選んだ場合は場に対象がいなくても発動できる。
    const reqSide = def.fx.choose ? chosenTargetSide(def, extra.choices) : def.needsTarget;
    if (def.needsTarget && reqSide) {
      if (!target || target.uid == null && target.side !== 'leader') {
        // 付与だけが対象を取るスペルは、対象なしでも使える（付与だけ発動しない）
        if (!isTargetOptional(def)) return { error: '対象を選んでください' };
      } else {
        if (target.side === 'leader') {
          if (def.needsTarget !== 'foeOrLeader') return { error: '対象を選んでください' };
          targetLeader = true;
        } else {
          if (target.side !== 'foe' && target.side !== 'own') return { error: '対象を選んでください' };
          if ((reqSide === 'foe' || reqSide === 'foeOrLeader') && target.side !== 'foe') return { error: '相手のモンスターを選んでください' };
          if (reqSide === 'own' && target.side !== 'own') return { error: '自分のモンスターを選んでください' };
          // reqSide === 'any' はどちらでもよい
          const owner = target.side === 'foe' ? foe : me;
          targetF = owner.field.find(f => f.uid === target.uid);
          if (!targetF) return { error: '対象のモンスターがいません' };
          // コスト制限つきバウンス（快晴）
          const tDef = owner.cards[targetF.defId];
          if (def.fx.bounceTargetMaxCost) {
            const max = me.deck.length % 2 === 1 ? def.fx.bounceTargetMaxCost.odd : def.fx.bounceTargetMaxCost.even;
            if (tDef.cost > max) return { error: `コスト${max}以下のモンスターを選んでください` };
          }
          if ((def.fx.bounceTarget || def.fx.bounceOwnTarget) && tDef.cantBounce) {
            return { error: 'そのモンスターは手札に戻せません' };
          }
        }
      }
    }
    if (def.fx.discardChoice && def.fx.discardChoice.min > 0 &&
        me.hand.length - 1 < def.fx.discardChoice.min) {
      return { error: '捨てる手札がありません' };
    }
    me.energy -= cost;
    me.playsThisTurn++;
    me.hand.splice(handIndex, 1);
    me.discard.push(card);
    g.lastPlay = { who: me.name, name: def.name, text: def.text };
    const parts = [];
    const targetDef = targetF ? (target.side === 'foe' ? foe : me).cards[targetF.defId] : null;
    if (def.fx.dmgTarget && targetF) {
      if (def.fx.dmgTarget > 0) { targetF.hp -= def.fx.dmgTarget; parts.push(`${targetDef.name} に ${def.fx.dmgTarget} ダメージ`); }
      else { // マイナスは対象の回復（最大体力を超えない）
        const before = targetF.hp;
        targetF.hp = Math.min(targetF.maxHp, targetF.hp - def.fx.dmgTarget);
        parts.push(`${targetDef.name} の体力 ${targetF.hp - before} 回復`);
      }
    }
    if (def.fx.destroyTarget && targetF) { targetF.hp = 0; parts.push(`${targetDef.name} を破壊`); }
    if (def.fx.buffTarget && targetF) {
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
    if ((def.fx.bounceTarget || def.fx.bounceOwnTarget) && targetF) {
      bounceFollower(g, target.side === 'foe' ? 1 - pi : pi, targetF);
      parts.push(`${targetDef.name} を手札に戻した`);
      if (target.side === 'own' && def.fx.summonIfBouncedOwn) {
        for (let i = 0; i < def.fx.summonIfBouncedOwn.count; i++) {
          const f = summonDefFollower(g, pi, def.fx.summonIfBouncedOwn.def);
          if (f) parts.push(`${def.fx.summonIfBouncedOwn.def.name} を出した`);
        }
      }
    }
    if (def.fx.bounceTargetToDeck && targetF) {
      const i = foe.field.indexOf(targetF);
      if (i >= 0) { foe.field.splice(i, 1); foe.deck.push({ uid: targetF.uid, defId: targetF.defId }); }
      parts.push(`${targetDef.name} を山札に戻した`);
    }
    // 選択肢の中の対象効果（歩く・斜陽）
    if (def.fx.choose && targetF && Array.isArray(extra.choices)) {
      for (const ci of extra.choices) {
        const o = def.fx.choose.options[ci];
        if (!o) continue;
        if (o.buffTarget) { applyBuff(targetF, o.buffTarget[0], o.buffTarget[1]); parts.push(`${targetDef.name} を強化`); }
        if (o.setHpTarget) { targetF.maxHp = Math.max(targetF.maxHp, o.setHpTarget); targetF.hp = o.setHpTarget; parts.push(`${targetDef.name} の体力を${o.setHpTarget}にした`); }
        if (o.dmgTarget) { targetF.hp -= o.dmgTarget; parts.push(`${targetDef.name} に ${o.dmgTarget} ダメージ`); }
        if (o.debuffTarget) { applyBuff(targetF, o.debuffTarget[0], o.debuffTarget[1]); parts.push(`${targetDef.name} を弱体化`); }
      }
    }
    if (def.fx.grantLastwords && targetF) {
      applyGrant(targetF, def.fx.grantLastwords);
      parts.push(`${targetDef.name} に「ラストワード：${describeFx(def.fx.grantLastwords).join('、')}」を付与`);
    }
    if (def.fx.dmgTargetOrLeader) {
      const [leaderDmg, followerDmg] = def.fx.dmgTargetOrLeader;
      if (targetLeader) {
        if (!foe.shield) foe.hp -= leaderDmg;
        parts.push(`相手リーダーに ${leaderDmg} ダメージ`);
      } else if (targetF) {
        targetF.hp -= followerDmg;
        parts.push(`${targetDef.name} に ${followerDmg} ダメージ`);
      }
    }
    if (def.fx.tapBuffTarget && targetF) {
      targetF.tapped = true; targetF.attacked = true;
      applyBuff(targetF, def.fx.tapBuffTarget[0], def.fx.tapBuffTarget[1]);
      parts.push(`${targetDef.name} をタップして強化`);
    }
    if (def.fx.bounceTargetMaxCost && targetF) {
      const owner = target.side === 'foe' ? foe : me;
      owner.field.splice(owner.field.indexOf(targetF), 1);
      owner.deck.push({ uid: targetF.uid, defId: targetF.defId });
      parts.push(`${targetDef.name} を山札に戻した`);
    }
    parts.push(...resolveFx(g, pi, def.fx, {
      targetF, choices: extra.choices, discardUids: extra.discardUids,
    }));
    addLog(g, `${me.name} の「${def.name}」： ${parts.join('、') || def.text}`);
  }
  resolveDeaths(g);
  checkEnd(g);
  return { ok: true };
}

// 選択待ち効果の解決（フィールドカード「天使」：各プレイヤーのターン開始時）
function resolveChoiceInner(g, pi, index, uids) {
  if (!g.pendingChoice || g.pendingChoice.pi !== pi) return { error: '選択待ちではありません' };
  const me = g.players[pi];
  const foe = g.players[1 - pi];
  const kind = g.pendingChoice.kind;
  const n = g.pendingChoice.n || 1;
  const amount = g.pendingChoice.amount || 0;
  const sourceName = g.pendingChoice.sourceName || null;
  if (kind === 'dmgChoiceFoe') {
    const uid = Array.isArray(uids) ? uids[0] : null;
    const t = aliveField(foe).find(f => f.uid === uid);
    if (!t) return { error: '対象の相手モンスターを選んでください' };
    advanceChoice(g);
    t.hp -= amount;
    addLog(g, `${sourceName ? sourceName + '： ' : ''}${foe.cards[t.defId].name} に ${amount} ダメージ`);
    resolveDeaths(g);
    checkEnd(g);
    return { ok: true };
  }
  if (kind === 'block') {
    const choice = g.pendingChoice;
    const atkPi = choice.attackerPi;
    const atkP = g.players[atkPi];
    const atk = atkP.field.find(f => f.uid === choice.attackerUid);
    const uid = Array.isArray(uids) ? uids[0] : null;
    let blocker = null;
    if (uid != null) {
      blocker = aliveField(me).find(f => f.uid === uid);
      if (!blocker) return { error: 'ブロックするモンスターを選んでください' };
      if (blocker.tapped) return { error: 'タップ中のモンスターはブロックできません' };
      if (me.cards[blocker.defId].cantBlock) return { error: 'このモンスターはブロックできません' };
      if (choice.mustBlock && !me.cards[blocker.defId].ward) {
        return { error: '守護のモンスターでブロックしなければなりません' };
      }
    } else if (choice.mustBlock) {
      return { error: '守護のモンスターでブロックしなければなりません' };
    }
    advanceChoice(g);
    if (atk && atk.hp > 0 && atkP.field.includes(atk)) {
      if (blocker) addLog(g, `${me.cards[blocker.defId].name} がブロックした`);
      resolveCombat(g, atkPi, atk, blocker, !!blocker);
    }
    resolveDeaths(g);
    checkEnd(g);
    return { ok: true };
  }
  if (kind === 'targetFx') {
    const choice = g.pendingChoice;
    const cands = targetFxCandidates(g, choice);
    const list = Array.isArray(uids) ? [...new Set(uids)] : [];
    const min = Math.min(choice.min || 0, cands.length);
    const max = Math.min(choice.n || 1, cands.length);
    if (list.length < min || list.length > max) {
      return { error: `対象を${min === max ? min : min + '〜' + max}体選んでください` };
    }
    if (choice.fx && choice.fx.exactOrZero != null &&
        list.length !== 0 && list.length !== Math.min(choice.fx.exactOrZero, cands.length)) {
      return { error: `対象を0体か${Math.min(choice.fx.exactOrZero, cands.length)}体選んでください` };
    }
    const targets = list.map(uid => cands.find(f => f.uid === uid));
    if (targets.some(t => !t)) return { error: '対象のモンスターを選んでください' };
    const targetDefs = targets.map(t => {
      const ownerPi = g.players[pi].field.includes(t) ? pi : 1 - pi;
      return g.players[ownerPi].cards[t.defId];
    });
    advanceChoice(g);
    for (const t of targets) {
      const ownerPi = g.players[pi].field.includes(t) ? pi : 1 - pi;
      const owner = g.players[ownerPi];
      const tName = owner.cards[t.defId].name;
      const fx = choice.fx || {};
      if (fx.dmg) { t.hp -= fx.dmg; addLog(g, `${sourceName ? sourceName + '： ' : ''}${tName} に ${fx.dmg} ダメージ`); }
      if (fx.destroy) { t.hp = 0; addLog(g, `${sourceName ? sourceName + '： ' : ''}${tName} を破壊`); }
      if (fx.debuff) { applyBuff(t, fx.debuff[0], fx.debuff[1]); addLog(g, `${sourceName ? sourceName + '： ' : ''}${tName} を弱体化`); }
      if (fx.tapDebuff) {
        t.tapped = true; t.attacked = true;
        applyTempBuff(t, fx.tapDebuff[0], fx.tapDebuff[1]);
        addLog(g, `${sourceName ? sourceName + '： ' : ''}${tName} をタップし、このターン攻撃${fx.tapDebuff[0]}`);
      }
      if (fx.bounceToDeck) {
        const i = owner.field.indexOf(t);
        if (i >= 0) { owner.field.splice(i, 1); owner.deck.push({ uid: t.uid, defId: t.defId }); }
        addLog(g, `${sourceName ? sourceName + '： ' : ''}${tName} を山札に戻した`);
      }
      if (fx.bounceHand) { bounceFollower(g, ownerPi, t); addLog(g, `${tName} を手札に戻した`); }
      if (fx.steal && ownerPi !== pi && me.field.length < FIELD_LIMIT) {
        owner.field.splice(owner.field.indexOf(t), 1);
        t.sick = true; t.attacked = true; // 奪ったターンは攻撃できない
        const def = owner.cards[t.defId];
        if (!me.cards[t.defId]) me.cards[t.defId] = JSON.parse(JSON.stringify(def));
        me.field.push(t);
        addLog(g, `${sourceName ? sourceName + '： ' : ''}${tName} のコントロールを奪った`);
      }
      if (fx.setHpBattle) {
        t.atk = 1; t.maxHp = Math.max(t.maxHp, 1); t.hp = 1;
        addLog(g, `${sourceName ? sourceName + '： ' : ''}${tName} を1/1にした`);
        const src = fx.sourceUid != null ? me.field.find(f => f.uid === fx.sourceUid) : null;
        if (fx.battle && src && src.hp > 0) {
          t.hp -= effAtk(g, pi, src);
          src.hp -= effAtk(g, ownerPi, t);
          addLog(g, `${me.cards[src.defId].name} と ${tName} がバトルした`);
        }
      }
      if (fx.tap) { t.tapped = true; t.attacked = true; addLog(g, `${sourceName ? sourceName + '： ' : ''}${tName} をタップ`); }
    }
    // 連鎖する対象選択（トンズラブタ／ホエルドッグ／爆弾魔）
    const chain = choice.chain;
    if (chain && chain.kind === 'tonzuraOwn') {
      const matched = targetDefs.length > 0 && attrMatches(targetDefs[0], ['白', '黄']);
      enqueueTargetFx(g, pi, 'foe', 1, { destroy: true }, sourceName,
        '破壊する相手モンスター1体を選ぶ',
        { chain: { kind: 'tonzuraDestroy', matched } });
    } else if (chain && chain.kind === 'tonzuraDestroy' && chain.matched) {
      enqueueTargetFx(g, pi, 'foe', 1, { tap: true }, sourceName,
        'タップする相手モンスター1体を選ぶ');
    } else if (chain && chain.kind === 'hoeldogOwn') {
      const matched = targetDefs.length > 0 && attrMatches(targetDefs[0], chain.colors || []);
      enqueueTargetFx(g, pi, 'foe', 1, matched ? { destroy: true } : { bounceHand: true }, sourceName,
        matched ? '破壊する相手モンスター1体を選ぶ' : '手札に戻す相手モンスター1体を選ぶ');
    } else if (chain && chain.kind === 'ubaiOwn') {
      enqueueTargetFx(g, pi, 'foe', 1, { steal: true }, sourceName,
        'コントロールを得る相手モンスター1体を選ぶ');
    } else if (chain && chain.kind === 'vrabbitOwn') {
      const matched = targetDefs.length > 0 && attrMatches(targetDefs[0], chain.colors || []);
      const src = chain.sourceUid != null ? me.field.find(f => f.uid === chain.sourceUid) : null;
      if (matched && src) { src.unblockable = true; addLog(g, `${sourceName ? sourceName + '： ' : ''}ブロックされなくなった`); }
    } else if (chain && chain.kind === 'fujinOwn') {
      const matched = targetDefs.length > 0 && attrMatches(targetDefs[0], chain.colors || []);
      enqueueTargetFx(g, pi, 'foe', 1,
        { setHpBattle: true, battle: matched, sourceUid: chain.sourceUid }, sourceName,
        '1/1にする相手モンスター1体を選ぶ');
    } else if (chain && chain.kind === 'bakudanma' && targets.length >= chain.need) {
      for (const t of aliveField(foe)) t.hp = 0;
      addLog(g, `${sourceName ? sourceName + '： ' : ''}相手モンスターを全て破壊`);
    }
    resolveDeaths(g);
    checkEnd(g);
    return { ok: true };
  }
  if (kind === 'returnToDeck' || kind === 'discardFromHand') {
    // 手札からちょうど n 枚（手札が足りなければある分だけ）を選ぶ選択。
    // 不正・不足・重複した uid では解決せず、選択待ちのままにする
    // （空選択でランダムに捨てると、対人戦で意図しない解決になってしまう）。
    const need = Math.min(n, me.hand.length);
    const list = Array.isArray(uids) ? [...new Set(uids)] : [];
    if (list.length !== need || list.some(uid => !me.hand.some(c => c.uid === uid))) {
      return { error: kind === 'returnToDeck'
        ? `手札から${need}枚選んで山札に戻してください`
        : `手札から${need}枚選んで捨ててください` };
    }
    advanceChoice(g);
    let done = 0;
    for (const uid of list) {
      const i = me.hand.findIndex(c => c.uid === uid);
      if (i < 0) continue;
      const [card] = me.hand.splice(i, 1);
      if (kind === 'returnToDeck') me.deck.push(card); else me.discard.push(card);
      done++;
    }
    addLog(g, kind === 'returnToDeck' ? `${me.name} は手札${done}枚を山札に戻した` : `${me.name} は手札${done}枚を捨てた`);
    resolveDeaths(g);
    checkEnd(g);
    return { ok: true };
  }
  if (kind === 'tenshi' && index !== 0 && index !== 1 && index !== 2) {
    return { error: '天使の選択を選んでください' };
  }
  advanceChoice(g);
  if (kind === 'tenshi') {
    if (index === 1) {
      const t = aliveField(me).sort((a, b) => effAtk(g, pi, a) - effAtk(g, pi, b))[0];
      if (t) { t.hp = 0; addLog(g, `天使の選択： ${me.cards[t.defId].name} を破壊`); }
    } else if (index === 2) {
      const cands = aliveField(foe);
      for (let n = 0; n < 2 && cands.length; n++) {
        const ft = randOf(cands);
        applyBuff(ft, 2, 2);
        addLog(g, `天使の選択： ${foe.cards[ft.defId].name} を+2/+2`);
      }
    } else {
      const parts = resolveFx(g, pi, { millSelf: 2 }, {});
      addLog(g, `天使の選択： ${parts.join('、') || '山札を2枚墓地へ'}`);
    }
  }
  resolveDeaths(g);
  checkEnd(g);
  return { ok: true };
}

// 戦闘解決。tf がいればモンスター同士（タップ中は反撃なし）、いなければリーダーへ。
// isBlock=true は防御側がブロック宣言した場合（ブロックしたモンスターはタップする。
// 白のクイーン等 onBlock の readySelfOncePerTurn でアンタップできる）。
// 戦闘時（onCombat）・防御時（onBlock）トリガーはダメージ計算の前に解決する。
// トリガーで対象選択待ちになった場合はダメージ計算を保留し、選択解決後に再開する。
function resolveCombat(g, pi, atk, tf, isBlock) {
  const me = g.players[pi];
  const foe = g.players[1 - pi];
  const atkDef = me.cards[atk.defId];
  if (tf && tf.hp > 0 && foe.field.includes(tf)) {
    const tfDef = foe.cards[tf.defId];
    if (isBlock) tf.tapped = true;
    // 戦闘時トリガー（攻撃側・防御側の両方。独眼竜・第六天魔王・関ケ原付与など）
    for (const gfx of ((atk.grantedTriggers || {}).onCombat || [])) {
      const parts = resolveFx(g, pi, gfx, { sourceF: atk, combatTargetF: tf });
      if (parts.length) addLog(g, `${atkDef.name} の付与能力： ${parts.join('、')}`);
    }
    if (atkDef.onCombat) {
      const parts = resolveFx(g, pi, atkDef.onCombat, { sourceF: atk, combatTargetF: tf });
      if (parts.length) addLog(g, `${atkDef.name} の戦闘時： ${parts.join('、')}`);
    }
    for (const gfx of ((tf.grantedTriggers || {}).onCombat || [])) {
      const parts = resolveFx(g, 1 - pi, gfx, { sourceF: tf, combatTargetF: atk, attackerF: atk });
      if (parts.length) addLog(g, `${tfDef.name} の付与能力： ${parts.join('、')}`);
    }
    if (tfDef.onCombat) {
      const parts = resolveFx(g, 1 - pi, tfDef.onCombat, { sourceF: tf, combatTargetF: atk, attackerF: atk });
      if (parts.length) addLog(g, `${tfDef.name} の戦闘時： ${parts.join('、')}`);
    }
    // 防御時トリガー（ブロックしたとき／アンタップ対象への直接攻撃時。タップ中への直接攻撃では発動しない）
    if ((isBlock || !tf.tapped) && tfDef.onBlock) {
      const parts = resolveFx(g, 1 - pi, tfDef.onBlock, { sourceF: tf, attackerF: atk });
      if (parts.length) addLog(g, `${tfDef.name} の防御時： ${parts.join('、')}`);
    }
    if (g.pendingChoice) {
      g.pendingCombatDamage = { pi, attackerUid: atk.uid, tfUid: tf.uid, isBlock: !!isBlock };
      return;
    }
    combatDamage(g, pi, atk, tf, isBlock);
  } else if (!tf && atk.hp > 0 && me.field.includes(atk)) {
    for (const gfx of ((atk.grantedTriggers || {}).onCombat || [])) {
      const parts = resolveFx(g, pi, gfx, { sourceF: atk });
      if (parts.length) addLog(g, `${atkDef.name} の付与能力： ${parts.join('、')}`);
    }
    if (atkDef.onCombat) {
      const parts = resolveFx(g, pi, atkDef.onCombat, { sourceF: atk });
      if (parts.length) addLog(g, `${atkDef.name} の戦闘時： ${parts.join('、')}`);
    }
    if (g.pendingChoice) {
      g.pendingCombatDamage = { pi, attackerUid: atk.uid, tfUid: null, isBlock: false };
      return;
    }
    combatDamage(g, pi, atk, null, false);
  }
}

// 戦闘のダメージ計算と戦闘勝利時トリガー（攻撃側・防御側の両方）
function combatDamage(g, pi, atk, tf, isBlock) {
  const me = g.players[pi];
  const foe = g.players[1 - pi];
  const atkDef = me.cards[atk.defId];
  if (tf) {
    if (!(atk.hp > 0 && me.field.includes(atk) && foe.field.includes(tf) && tf.hp > 0)) return;
    const tfDef = foe.cards[tf.defId];
    const dmgToTf = effAtk(g, pi, atk);
    const dmgToAtk = (!isBlock && tf.tapped) ? 0 : effAtk(g, 1 - pi, tf);
    tf.hp -= dmgToTf;
    if (tfDef.combatImmune && tf.hp < 1) tf.hp = 1;
    atk.hp -= dmgToAtk;
    if (atkDef.combatImmune && atk.hp < 1) atk.hp = 1;
    addLog(g, `${atkDef.name} の攻撃： ${tfDef.name} と戦闘（${dmgToTf} ⇔ ${dmgToAtk}${!isBlock && tf.tapped ? '・タップ中で反撃なし' : ''}）`);
    const winFx = (winnerPi, winner, loser) => {
      const wDef = g.players[winnerPi].cards[winner.defId];
      for (const gfx of ((winner.grantedTriggers || {}).onCombatWin || [])) {
        const parts = resolveFx(g, winnerPi, gfx, { sourceF: winner, combatTargetF: loser });
        if (parts.length) addLog(g, `${wDef.name} の付与能力： ${parts.join('、')}`);
      }
      if (wDef.onCombatWin) {
        const parts = resolveFx(g, winnerPi, wDef.onCombatWin, { sourceF: winner, combatTargetF: loser });
        if (parts.length) addLog(g, `${wDef.name} の戦闘勝利時： ${parts.join('、')}`);
      }
    };
    if (tf.hp <= 0 && atk.hp > 0) winFx(pi, atk, tf);
    else if (atk.hp <= 0 && tf.hp > 0) winFx(1 - pi, tf, atk);
  } else if (atk.hp > 0 && me.field.includes(atk)) {
    if (foe.shield) {
      addLog(g, `${atkDef.name} の攻撃： ${foe.name} のリーダーはダメージを受けなかった`);
    } else {
      const dmg = effAtk(g, pi, atk);
      foe.hp -= dmg;
      addLog(g, `${atkDef.name} の攻撃： ${foe.name} に ${dmg} ダメージ`);
    }
  }
}

// 攻撃宣言後の進行（ブロック選択待ち／直接戦闘／リーダー攻撃）。
// 攻撃時トリガーで対象選択待ちになった場合は選択解決後にここへ戻る。
function proceedAttack(g, pi, atk, target) {
  const me = g.players[pi];
  const foe = g.players[1 - pi];
  const atkDef = me.cards[atk.defId];
  const unblockable = !!(atkDef.unblockable || atk.unblockable);
  if (target.type === 'leader') {
    const blockers = unblockable ? [] : eligibleBlockers(g, 1 - pi);
    if (blockers.length && atk.hp > 0 && me.field.includes(atk)) {
      enqueueChoice(g, { pi: 1 - pi, kind: 'block', attackerPi: pi, attackerUid: atk.uid,
        mustBlock: blockers.some(f => foe.cards[f.defId].ward) });
      addLog(g, `${atkDef.name} が ${foe.name} のリーダーに攻撃宣言（ブロック選択待ち）`);
      return { ok: true, pendingBlock: true };
    }
    resolveCombat(g, pi, atk, null, false);
  } else {
    const tf = foe.field.find(f => f.uid === target.uid);
    if (tf && tf.hp > 0) resolveCombat(g, pi, atk, tf, false);
  }
  resolveDeaths(g);
  checkEnd(g);
  return { ok: true };
}

// 選択解決後に保留中の戦闘を再開する
function resumePendingCombat(g) {
  if (g.phase !== 'playing' || g.pendingChoice) return;
  if (g.pendingCombatDamage) {
    const pc = g.pendingCombatDamage;
    g.pendingCombatDamage = null;
    const atk = g.players[pc.pi].field.find(f => f.uid === pc.attackerUid);
    const tf = pc.tfUid != null
      ? g.players[1 - pc.pi].field.find(f => f.uid === pc.tfUid) : null;
    if (atk) combatDamage(g, pc.pi, atk, tf || null, pc.isBlock);
    resolveDeaths(g);
    checkEnd(g);
    return;
  }
  if (g.pendingCombat) {
    const pc = g.pendingCombat;
    g.pendingCombat = null;
    const atk = g.players[pc.pi].field.find(f => f.uid === pc.attackerUid);
    if (atk && atk.hp > 0) proceedAttack(g, pc.pi, atk, pc.target);
  }
}

function resolveChoice(g, pi, index, uids) {
  const r = resolveChoiceInner(g, pi, index, uids);
  if (r && !r.error) resumePendingCombat(g);
  return r;
}

// ブロックできるモンスター（アンタップ・ブロック不可でない。召喚酔い中でも可）
function eligibleBlockers(g, pi) {
  const p = g.players[pi];
  return aliveField(p).filter(f => !f.tapped && !p.cards[f.defId].cantBlock);
}

// モンスターの攻撃宣言。
// target: { type: 'leader' } または { type: 'follower', uid }
// - リーダーへの攻撃：防御側がアンタップのモンスター1体で任意ブロックできる（選択待ち）。
//   アンタップの守護がいる場合は守護で必ずブロック。ブロックされない攻撃は選択なしで通る。
// - モンスターへの直接攻撃：原則タップ中のみ。attackUntapped 持ちはアンタップも攻撃可。
function attack(g, pi, attackerUid, target) {
  if (g.phase !== 'playing') return { error: 'ゲームが始まっていません' };
  if (pi !== g.turn) return { error: '相手のターンです' };
  const me = g.players[pi];
  const foe = g.players[1 - pi];
  const atk = me.field.find(f => f.uid === attackerUid);
  if (!atk) return { error: 'そのモンスターはいません' };
  const atkDef = me.cards[atk.defId];
  if (!target || (target.type !== 'leader' && target.type !== 'follower')) return { error: '攻撃対象を選んでください' };
  if (g.turnCount === 1 && pi === g.firstPlayer) return { error: '先攻1ターン目は攻撃できません' };
  if (atk.sick && !(atkDef.rushVsFollower && target.type === 'follower')) {
    return { error: '出したターンには攻撃できません（召喚酔い）' };
  }
  if (g.pendingChoice) return { error: '先に選択をしてください' };
  if (atk.tapped) return { error: 'タップ中のモンスターは攻撃できません' };
  if (atk.attacked) return { error: 'このモンスターはすでに攻撃しました' };
  if (effAtk(g, pi, atk) <= 0) return { error: '攻撃力が0のモンスターは攻撃できません' };
  if (target.type === 'leader' && atkDef.cantAttackLeader) return { error: 'このモンスターはリーダーを攻撃できません' };
  if (target.type === 'follower' && atkDef.cantAttackFollower) return { error: 'このモンスターはモンスターを攻撃できません' };

  const unblockable = !!(atkDef.unblockable || atk.unblockable);
  const untappedWards = eligibleBlockers(g, 1 - pi).filter(f => foe.cards[f.defId].ward);
  let tf = null;
  if (target.type === 'follower') {
    tf = foe.field.find(f => f.uid === target.uid && f.hp > 0);
    if (!tf) return { error: '対象のモンスターがいません' };
    if (!tf.tapped && !atkDef.attackUntapped) {
      return { error: 'アンタップのモンスターは直接攻撃できません（タップ中かリーダーを攻撃してください）' };
    }
    if (untappedWards.length && !foe.cards[tf.defId].ward && !unblockable) {
      return { error: '守護がいるため、リーダーを攻撃するか守護を攻撃しなければなりません' };
    }
  }

  me.attackedThisTurn = true;
  atk.attacksUsed = (atk.attacksUsed || 0) + 1;
  const maxAttacks = atkDef.doubleAttack ? 2 : 1;
  atk.attacked = atk.attacksUsed >= maxAttacks;
  atk.sick = false;
  // 攻撃するとタップする。2回攻撃（初めてタップしたときアンタップする系）は1回目でアンタップ状態に戻る
  atk.tapped = !(atkDef.doubleAttack && atk.attacksUsed < maxAttacks);

  // 攻撃時トリガー（自分＋味方の攻撃に反応するもの）
  for (const gfx of ((atk.grantedTriggers || {}).onAttack || [])) {
    const parts = resolveFx(g, pi, gfx, { sourceF: atk, combatTargetF: tf });
    if (parts.length) addLog(g, `${atkDef.name} の付与能力： ${parts.join('、')}`);
  }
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
  resolveDeaths(g);
  if (checkEnd(g)) return { ok: true };
  if (g.pendingChoice) {
    // 攻撃時トリガーの対象選択を先に解決してから、ブロック選択／戦闘へ進む
    g.pendingCombat = { pi, attackerUid: atk.uid, target };
    return { ok: true, pendingChoice: true };
  }
  return proceedAttack(g, pi, atk, target);
}

function endTurn(g, pi) {
  if (g.phase !== 'playing') return { error: 'ゲームが始まっていません' };
  if (pi !== g.turn) return { error: '相手のターンです' };
  if (g.pendingChoice) return { error: '先に選択をしてください' };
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
  // ターン終了時に手札に戻るモンスター
  for (const f of me.field.slice()) {
    const def = me.cards[f.defId];
    if (def && def.returnEndTurn && f.hp > 0) {
      bounceFollower(g, pi, f);
      addLog(g, `${def.name} は手札に戻った`);
    }
  }
  revertTempBuffs(me); // このターン限りの強化を戻す
  revertTempBuffs(g.players[1 - pi]); // 相手ターン中オーラの分も戻す
  for (const p of g.players) {
    for (const f of p.field) {
      if (f.tempGranted && f.grantedTriggers) { delete f.grantedTriggers.onAttack; delete f.grantedTriggers.onCombat; f.tempGranted = false; }
    }
  }
  me.playLimit = null; // プレイ制限はそのターンの終了で切れる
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
  if (p0.lo) p0.hp = 0;
  if (p1.lo) p1.hp = 0;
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

// モンスターの公開ビュー（場は両者とも公開情報）。cards は持ち主のセット。
// 付与されたラストワードも効果説明（fxText）に含めて両者に見えるようにする。
function followerView(g, ownerPi, f, cards) {
  const def = cards[f.defId];
  const fxText = describeCard(def);
  for (const gf of (f.granted || [])) fxText.push(`付与：ラストワード：${describeFx(gf).join('、')}`);
  return {
    uid: f.uid, defId: f.defId,
    name: def.name, icon: def.icon, color: def.color, cost: def.cost,
    atk: effAtk(g, ownerPi, f), hp: f.hp, maxHp: f.maxHp, attr: def.attr || null,
    ward: !!def.ward, rush: !!def.rush, tapped: !!f.tapped,
    unblockable: !!(def.unblockable || f.unblockable), attackUntapped: !!def.attackUntapped,
    cantBlock: !!def.cantBlock, cantAttackLeader: !!def.cantAttackLeader, cantAttackFollower: !!def.cantAttackFollower,
    cantBounce: !!def.cantBounce,
    sick: f.sick, canAttack: g.turnCount > 1 && !f.tapped && (!f.sick || !!def.rushVsFollower) && !f.attacked && effAtk(g, ownerPi, f) > 0,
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
  const pub = (p, ownerPi) => p ? ({
    name: p.name,
    hp: Math.max(0, p.hp), maxhp: p.maxhp,
    energy: p.energy, maxEnergy: p.maxEnergy,
    handCount: p.hand.length, deckCount: p.deck.length,
    field: p.field.map(f => followerView(g, ownerPi, f, p.cards)),
    fieldCard: p.fieldCard ? (() => {
      const def = p.cards[p.fieldCard.defId];
      return { uid: p.fieldCard.uid, defId: p.fieldCard.defId, name: def.name, icon: def.icon,
        color: def.color, cost: def.cost, attr: def.attr || null, text: def.text, fxText: describeCard(def) };
    })() : null,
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
      ...pub(me, pi),
      customDeck: !!me.customDeck,
      hand: me.hand.map(c => {
        const def = me.cards[c.defId];
        return {
          uid: c.uid, defId: c.defId, type: def.type,
          name: def.name, icon: def.icon, color: def.color, cost: effCost(me, c), baseCost: def.cost, attr: def.attr || null,
          atk: def.atk, hp: def.hp, ward: !!def.ward, rush: !!def.rush,
          needsTarget: def.needsTarget || null,
          targetOptional: isTargetOptional(def),
          choose: (() => { const fx = def.type === 'follower' ? def.fanfare : def.fx;
            return fx && fx.choose ? { pick: fx.choose.pick,
              options: fx.choose.options.map(o => describeFx(o).join('、')),
              optionTargets: fx.choose.options.map(o => fxTargetSide(o)) } : null; })(),
          discardChoice: (() => { const fx = def.type === 'follower' ? def.fanfare : def.fx;
            return fx && fx.discardChoice ? { min: fx.discardChoice.min, max: fx.discardChoice.max, returnToDeck: !!fx.discardChoice.returnToDeck } : null; })(),
          text: def.text,
          fxText: describeCard(def),
        };
      }),
    } : null,
    foe: pub(foe, 1 - pi),
    pendingChoice: g.pendingChoice && g.pendingChoice.pi === pi ? {
      kind: g.pendingChoice.kind, choiceId: g.pendingChoice.choiceId || null,
      n: g.pendingChoice.n || 1, min: g.pendingChoice.min != null ? g.pendingChoice.min : null,
      amount: g.pendingChoice.amount || 0, sourceName: g.pendingChoice.sourceName || null,
      side: g.pendingChoice.side || null, label: g.pendingChoice.label || null,
      atkAtMost: g.pendingChoice.atkAtMost != null ? g.pendingChoice.atkAtMost : null,
      costAtMost: g.pendingChoice.costAtMost != null ? g.pendingChoice.costAtMost : null,
      excludeUid: g.pendingChoice.excludeUid != null ? g.pendingChoice.excludeUid : null,
      excludeCantBounce: !!(g.pendingChoice.fx && g.pendingChoice.fx.bounceHand),
      mustBlock: !!g.pendingChoice.mustBlock,
      attacker: g.pendingChoice.kind === 'block' ? (() => {
        const ap = g.players[g.pendingChoice.attackerPi];
        const a = ap.field.find(f => f.uid === g.pendingChoice.attackerUid);
        return a ? { uid: a.uid, name: ap.cards[a.defId].name, icon: ap.cards[a.defId].icon,
          atk: effAtk(g, g.pendingChoice.attackerPi, a), hp: a.hp } : null;
      })() : null,
    } : null,
    waitingChoice: g.pendingChoice && g.pendingChoice.pi !== pi ? { kind: g.pendingChoice.kind } : null,
    lastPlay: g.lastPlay,
    log: g.log.slice(-40),
  };
}

const __exports = {
  CARDS, DECK_LIST, DECK_SIZE, MAX_COPIES, TOKEN_ID, MAX_CARD_KINDS, MAX_ENERGY_CAP, ATTRS,
  newGame, startGame, playCard, attack, endTurn, surrender, restart, viewFor, resolveChoice, effCost, effAtk,
  resolveLoadout, sanitizeCardSet, sanitizeCard, validateDeck, describeFx, describeCard, isTargetOptional,
  START_MAX_ENERGY, fxTargetSide, chosenTargetSide, deckColorCount, startEnergyFor, eligibleBlockers,
  // テスト用に内部関数も公開
  _internal: { makePlayer, makeCard, drawCards, startTurn, checkEnd, resolveDeaths, resolveFx, isStandardLoadout },
};
if (typeof module !== 'undefined' && module.exports) module.exports = __exports;
if (typeof window !== 'undefined') window.MonsterGame = __exports;
