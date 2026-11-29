/**
 * 시험지 검수에서 되풀이해 지적된 것을 규칙으로 모은 곳.
 * 프롬프트(server/quizPrompts.js)와 받은 뒤 검사(quizClient.js)가 같은 목록을 쓴다.
 */

import { inflectionKey, silentEKey, derivationKey, findWholeWord } from './duplicates.js'
import { splitSentences } from './passages.js'
import { tokenize } from './tokenize.js'

/**
 * PART V 선택지 난이도는 **고3(수능 준비 어휘)까지**다 — 사용자 결정 (Week 09 검수 뒤).
 * 검수는 adversary · stagnation · harness 같은 오답이 "고2 수준을 넘는다" 고 짚었지만, 기준을 고3 으로 정해
 * 이런 수능 어휘는 쓸 수 있다. 막는 것은 **수능 범위를 넘는 드문 말**뿐이다.
 *
 * 아래는 Week 07 · 08 시험지 PART V 오답 가운데 그런 말이다(검수 목록이 아니라 이 목록을 만들며 골랐다).
 * 프롬프트에 ✗ 예로 싣고, 받은 뒤 다시 나오면 짚는다. 검수에서 새로 지적되면 여기에 더한다.
 */
export const BEYOND_EXAM_DISTRACTORS = [
  'mendicant', 'vassal', 'junta', 'placatory', 'indemnity', 'lapse into oblivion', 'recede from prominence',
]

/**
 * PART V 근접 오답의 예 — 시험지 검수(Week 06~09)가 낸 것. 프롬프트에 그대로 싣는다.
 * 오답이 모두 반대 방향이라 "쉬운 반대말을 지우고 남은 것을 다 고르면" 풀렸다(06-30 · 07-26).
 * 선생님 기준: 버리는 선지는 1개, 오답이 모두 같은 방향이면 답이 드러난다.
 */
export const NEAR_DISTRACTOR_EXAMPLES = [
  { answer: 'ward off · fend off · repel', near: 'put off', why: "같은 off 구동사지만 '연기하다' 라는 뜻이라 막아 낸다는 뜻이 아니다" },
  { answer: '(보험) premium', near: 'tax', why: '내는 돈이지만 보험사가 걷는 돈이 아니다' },
  { answer: 'havoc · chaos (금융망에 일으키는 혼란)', near: 'panic', why: '혼란 계열이지만 금융망은 공황에 빠지는 주체가 아니다' },
  { answer: 'a flash of insight · inspiration (돌파구의 원천)', near: 'memory', why: "a flash of 는 되지만 '돌파구의 원천' 이라는 문맥에 맞지 않는다" },
]

/** PART V 선택지 역할 — 정답 · 버리는 선지(반대 방향 쉬운 말, 문항마다 1개) · 근접 오답 */
export const CHOICE_ROLES = ['정답', '버림', '근접']

const keyOf = (word) => {
  const w = String(word || '').toLowerCase().replace(/\s+/g, ' ').trim()
  return /\s/.test(w) ? w : inflectionKey(w) || w
}
const BEYOND_KEYS = new Set(BEYOND_EXAM_DISTRACTORS.map(keyOf))

/** 수능 범위를 넘는 드문 말로 짚어 둔 오답인지 */
export const isBeyondExamDistractor = (word) => BEYOND_KEYS.has(keyOf(word))

/**
 * PART VI 이야기의 도입과 마무리. 매번 같은 틀로 쓰면 3주 만에 AI 글로 읽힌다
 * (Week 07~09: "[이름] spent N years as a [직업] in a [장소]" 로 시작해 "His patience proved …" 로 끝남).
 * 생성할 때마다 하나씩 골라 프롬프트에 박는다.
 */
export const STORY_OPENINGS = [
  '인물이 한창 일하는 장면 한가운데에서 시작한다 — 지금 무엇을 하고 있는지부터 보여준다',
  '인물이나 주변 사람이 한 말 한 마디(따옴표 대사)로 시작한다',
  '어느 날 생긴 문제나 뜻밖의 일로 시작한다',
  '구체적인 시각과 장소의 장면 묘사로 시작한다 (예: "At five in the morning, the ferry dock was still dark.")',
  '인물이 손에 든 물건 하나를 묘사하며 시작한다',
  '주변 사람(학생 · 이웃 · 손님 · 동료)의 눈에 비친 인물의 모습으로 시작한다',
]

export const STORY_ENDINGS = [
  '인물의 구체적인 행동 하나로 끝낸다',
  '인물이나 다른 사람의 대사 한 마디로 끝낸다',
  '작은 반전이나 뜻밖의 결과로 끝낸다',
  '처음 장면과 이어지는 마지막 장면 묘사로 끝낸다',
]

/**
 * 빈칸 바로 앞의 관사를 a(n) 으로 바꾼다. "a ___" 는 모음으로 시작하는 보기를 후보에서 빼 버린다
 * (Week 03 검수 35번: "Mina noticed a ___" 라 authenticity 가 빠졌다. Week 01 은 a(n) 이었다).
 * PART VI 의 `{35}` 표시와 PART V 의 밑줄 빈칸을 모두 받는다. 이미 a(n) 이면 그대로 둔다. 대문자는 살린다(An → A(n)).
 */
export function neutralArticles(text) {
  return String(text ?? '').replace(/\b(an?)(\s+)(?=\{\d+\}|_{3,})/gi, (_, art, space) => `${art[0]}(n)${space}`)
}

/** "Elena Ruiz spent thirty years as a child psychologist in …" 같은 소개 틀 */
const INTRO_TEMPLATE = /\b(?:had\s+)?spent\s+(?:[\w-]+\s+){0,3}years?\s+(?:working\s+)?as\s+an?\b/i

/** 덕목을 말로 정리하는 마무리 — "His patience proved …", "… with patience and respect." */
const VIRTUE_WORDS =
  /\b(?:patience|persistence|perseverance|kindness|dedication|devotion|compassion|respect|courage|generosity|determination|commitment|integrity|humility|empathy|hard work)\b/i
const MORAL_VERBS = /\b(?:proved|taught|reminded|showed)\s+(?:\w+\s+){0,3}(?:that|how)\b/i

/**
 * PART VI 이야기가 되풀이된 틀에 걸리는지. 걸린 것을 사람이 읽을 문장으로 돌려준다.
 * @param {string} story `{31}` 같은 빈칸 표시가 든 본문
 */
export function storyPatternIssues(story) {
  const text = String(story || '').replace(/\{\d+\}/g, 'blank').trim()
  // 약어(Dr. Mina Park)에서 끊기지 않게 지문과 같은 문장 나누기를 쓴다
  const sentences = splitSentences(text)
  const first = sentences[0] || ''
  const last = sentences[sentences.length - 1] || ''
  const issues = []
  if (INTRO_TEMPLATE.test(first)) issues.push('첫 문장이 "이름 spent N years as a 직업" 틀')
  const virtue = last.match(VIRTUE_WORDS)
  if (virtue) issues.push(`마지막 문장이 덕목(${virtue[0]})을 말로 정리함`)
  else if (MORAL_VERBS.test(last)) issues.push('마지막 문장이 교훈으로 끝남')
  return issues
}

/* ------------------------------------------------------------------ */
/* PART VI 이야기의 인물 이름 — 최근 시험지에 나온 이름은 다시 쓰지 않는다 */
/* ------------------------------------------------------------------ */

/**
 * 이름을 살펴볼 최근 시험지 수. 앱이 들고 있는 시험지(지금 단어장의 시험지 + 단어장을 바꾸며 보관된 직전 작업의 시험지)를
 * 합쳐 최근 것부터 이만큼 본다 — 두 반을 번갈아 만들면 두 반의 시험지가 함께 들어온다.
 */
export const RECENT_STORIES = 6

/** 대문자로 시작하지만 이름이 아닌 말 — 호칭, 요일 · 달, 문장 첫머리에 흔한 말 */
const NOT_NAMES = new Set(
  (
    'Dr Mr Mrs Ms Miss Sir Madam Prof Professor Doctor Chef Captain Coach Nurse Officer Judge Aunt Uncle Grandma Grandpa Mom Dad ' +
    'Monday Tuesday Wednesday Thursday Friday Saturday Sunday ' +
    'January February March April May June July August September October November December ' +
    'He She They We You It His Her Their Its My Our Your The A An This That These Those Each Every Some Many Most All Both No Another ' +
    'But And So Yet Or Then Now Still Later Soon Finally Instead Meanwhile Suddenly Slowly Quietly Today Tonight Tomorrow Yesterday ' +
    'Once When While After Before As At In On By For From With Without Because Although Though Since Until If Even Just Only Not ' +
    'There Here What Why How Who Where Which Whose Outside Inside Across Behind Beside Under Over Through During Above Below Near ' +
    'Around Between Among Nothing Nobody Everyone Someone Something Everything Maybe Perhaps Again Already Never Always Sometimes Often ' +
    'One Two Three Four Five Six Seven Eight Nine Ten First Next Last'
  ).split(' ')
)
const TITLES = new Set(['Dr', 'Mr', 'Mrs', 'Ms', 'Prof', 'St'])

/**
 * 이야기에 나온 사람 이름(과 그 밖의 고유한 이름)을 코드로 뽑는다 — AI 를 부르지 않는다.
 *
 * 대문자로 시작하는 낱말 가운데
 *   - 문장 가운데에 한 번이라도 나온 것 (문장 첫 낱말은 원래 대문자라 가릴 수 없다)
 *   - 문장 첫머리에만 나왔더라도 두 번 이상이고, 소문자로는 한 번도 안 나온 것 (주인공 이름은 되풀이된다)
 * 호칭(Dr. · Mr.) · 요일 · 달 · 문장 첫머리에 흔한 말은 뺀다. 지명도 함께 잡힐 수 있다 — "쓰지 말 이름" 에 하나 더 실릴 뿐이다.
 * 놓치는 것은 문장 첫머리에 딱 한 번 나온 이름이다.
 *
 * @param {string} story `{31}` 같은 빈칸 표시가 든 본문
 * @returns {string[]} 나온 순서대로, 겹치지 않게
 */
export function storyNames(story) {
  const text = String(story || '').replace(/\{\d+\}/g, 'blank')
  const inside = new Map()
  const leading = new Map()
  const lower = new Set()
  const order = []
  let last = ''
  for (const m of text.matchAll(/[A-Za-z]+(?:['’-][A-Za-z]+)*/g)) {
    const word = m[0].replace(/['’]s$/, '')
    // 앞쪽의 공백 · 여는 따옴표를 걷고 본다. 글의 맨 앞이거나 문장을 끝내는 부호 뒤면 문장 첫 낱말이다 (호칭의 마침표는 아니다)
    const before = text.slice(0, m.index).replace(/[\s"'“”‘’(]+$/, '')
    const starts = !before || (/[.!?…]$/.test(before) && !(before.endsWith('.') && TITLES.has(last)))
    last = word
    if (/^[a-z]/.test(word)) lower.add(word.toLowerCase())
    if (!/^[A-Z][a-z]+/.test(word) || NOT_NAMES.has(word)) continue
    const counts = starts ? leading : inside
    counts.set(word, (counts.get(word) || 0) + 1)
    if (!order.includes(word)) order.push(word)
  }
  return order.filter((word) => inside.has(word) || (leading.get(word) >= 2 && !lower.has(word.toLowerCase())))
}

/**
 * 최근 시험지 이야기에 나온 이름 — PART VI 를 만들 때 "쓰지 말 이름" 으로 넘긴다 (같은 이름이 주마다 되풀이됐다).
 * 이야기가 있는 시험지를 만든 때가 늦은 것부터 limit 개 본다. 보관된 시험지가 없으면 빈 배열이다.
 * @param {Array<{createdAt?: number, gen?: object}>} quizzes 앱이 들고 있는 시험지들
 */
export function recentStoryNames(quizzes, limit = RECENT_STORIES) {
  const stories = (quizzes || [])
    .filter((q) => q?.gen?.byPart?.VI?.result?.story)
    .sort((a, b) => (b.createdAt || 0) - (a.createdAt || 0))
    .slice(0, limit)
    .map((q) => q.gen.byPart.VI.result.story)
  return [...new Set(stories.flatMap(storyNames))]
}

/**
 * PART III 힌트는 두 글자까지만 보여준다 — 사용자 결정 (Week 03 검수 20번).
 * 예전에는 정답 하나로 좁혀질 때까지 늘렸는데(Week 09 검수 뒤), subsequent 의 반의어가 prev___ 로 네 글자나 드러났다.
 */
export const HINT_MAX = 2

/**
 * PART III 유의어 · 반의어 문항의 첫 글자 힌트와, 그 힌트로 인정할 정답들.
 *
 * 같은 관계가 되는 다른 말(rivals)과 첫 글자가 겹치면 갈릴 때까지 늘리되 HINT_MAX 글자에서 멈춘다.
 * 거기서도 겹치는 말은 **함께 정답으로 인정**한다 — subsequent 의 반의어 pr___ 는 previous · prior · preceding 모두 정답.
 * 정답이 다른 말의 앞부분이어도(common / commonplace) 같은 방식이다.
 *
 * @param {string} answer AI 가 고른 정답
 * @param {string[]} rivals 같은 관계가 되는 다른 말 (AI 가 적은 것 + 단어장 후보)
 * @returns {{hint: string, accepted: string[], clash: string[]}}
 *   accepted — 인정하는 정답 (AI 정답이 맨 앞). clash — 한 글자로는 겹쳐서 힌트를 늘리게 만든 말
 */
export function uniqueHint(answer, rivals) {
  const a = String(answer || '').trim()
  if (!a) return { hint: '', accepted: [], clash: [] }
  const lower = a.toLowerCase()
  const others = [...new Set((rivals || []).map((r) => String(r || '').trim()).filter(Boolean))].filter(
    (r) => r.toLowerCase() !== lower && r[0].toLowerCase() === lower[0]
  )
  const sharing = (n) => others.filter((r) => r.toLowerCase().startsWith(lower.slice(0, n)))

  let n = 1
  while (n < Math.min(HINT_MAX, a.length) && sharing(n).length) n += 1
  return {
    hint: a.slice(0, n),
    accepted: [a, ...sharing(n)],
    clash: n > 1 ? sharing(n - 1) : [],
  }
}

/* ------------------------------------------------------------------ */
/* 배정에서 뒤로 미루는 표제어 — PART II · VI 의 조어, PART I 의 유의어 겹침 */
/* ------------------------------------------------------------------ */

/**
 * 하이픈으로 이은 말인지 — feast-of-digits · disciplinarian-in-chief · pay-as-you-drive 같은 조어가 여기 든다.
 *
 * 이런 말은 출처 문장 안에서만 뜻이 선다. PART VI 는 새 이야기에 그 말을 넣어야 하고 PART II 는 그 말을 영어로 풀어야 하는데,
 * 지문 밖에서는 넣을 자리도 풀 뜻도 없다 (실력반 Week 01 검수: PART VI 보기에 feast-of-digits).
 * 하이픈 낱말은 뜻이 굳은 것(self-evident · close-knit)도 풀이에 낱말 조각이 그대로 드러나 PART II 에 맞지 않는다
 * (self-correcting — "able to detect its own errors and fix them").
 *
 * 조어인지 굳은 말인지는 글자로 가를 수 없어 하이픈 낱말을 모두 본다. 빼는 것이 아니라 미루는 것이라 잃는 것이 없다 —
 * 다른 PART(I · III · V)에는 그대로 쓰이고, II · VI 도 다른 말이 모자라면 쓴다. 단어장 75개에서 하이픈 표제어는 1% 다.
 * `end up -ing` 의 -ing 처럼 낱말 사이가 아닌 하이픈은 세지 않는다.
 */
export const isHyphenCompound = (headword) => /[A-Za-z]-[A-Za-z]/.test(String(headword || ''))

const wordsIn = (text) => String(text || '').trim().split(/\s+/).filter(Boolean).length

/**
 * 단어장 유의어 가운데 표제어와 **낱말 수가 같은** 것의 수.
 *
 * PART I 은 우리말 뜻(어구는 낱말 수까지)만 보고 영어를 쓴다. 낱말 수가 같은 유의어는 그 자리에 그대로 들어맞아,
 * 학생이 유의어를 써도 틀렸다고 하기 어렵다 (실력반 Week 01 검수: "험담을 늘어놓다 (2)" → dish dirt · spread gossip).
 * 0 이면 단어장 안에는 겹칠 말이 없다 — 기회비용(opportunity cost)처럼 뜻이 하나로 좁혀지는 말이다.
 */
export function rivalSynonyms(row) {
  return rivalSynonymWords(row).length
}

/**
 * 단어장 유의어 가운데 표제어와 낱말 수가 같은 말들 (rivalSynonyms 가 세는 것).
 * 정답이 여러 낱말 어구인 PART I 문항에서는 이 말들을 채점 참고에 싣는다 — 괄호의 낱말 수까지 들어맞아 그 말도 답이 된다 (quizBuild · partOneNotes).
 */
export function rivalSynonymWords(row) {
  const n = wordsIn(row?.headword)
  return (row?.synonyms || []).map((s) => String(s?.word || '').trim()).filter((word) => word && wordsIn(word) === n)
}

/* ------------------------------------------------------------------ */
/* 어족 — 한 시험에서 같은 어족은 한 번만 출제한다                      */
/* ------------------------------------------------------------------ */

/**
 * 뜻을 뒤집는 접두사. 이것을 붙인 꼴과 뗀 꼴은 같은 어족이다 — 한쪽을 알면 다른 쪽이 풀린다.
 * re- · pre- · over- 처럼 뜻을 바꾸는 접두사는 넣지 않았다 (어원만 같은 다른 말이 더 많이 걸린다).
 */
const FAMILY_PREFIXES = ['non', 'dis', 'un', 'in', 'im', 'il', 'ir']

/** 접두사를 떼고 남는 말이 이보다 짧으면 떼지 않는다 (union → ion) */
const MIN_ROOT = 4

/**
 * 낱말의 어간 열쇠들 — 어간(duplicates 의 derivationKey)과, 뜻을 뒤집는 접두사를 뗀 말의 어간.
 * 두 낱말의 열쇠가 하나라도 겹치면 같은 어족이다. 어구는 통째로만 견준다(굴절만 뗀다).
 * 접두사는 어미보다 먼저 뗀다 — 어미부터 떼면 unstable 이 -able 을 잃고 unst 가 되어 stable 과 어긋난다.
 * 규칙 기반이라 어간이 바뀌는 쌍(deep · depth)은 놓친다 — 놓치면 예전과 같을 뿐이고, 단어장의 파생어 칸이 일부를 메운다.
 */
export function familyKeys(word) {
  const text = String(word || '').trim()
  const stem = derivationKey(text)
  if (!stem) return []
  if (/\s/.test(text)) return [stem]
  const whole = inflectionKey(text)
  const bare = FAMILY_PREFIXES.filter((p) => whole.startsWith(p) && whole.length - p.length >= MIN_ROOT).map((p) => derivationKey(whole.slice(p.length)))
  return [...new Set([stem, ...bare.filter(Boolean)])]
}

/** 두 낱말이 같은 어족인지 — 굴절형만 다르거나, 어간이 같거나, 한쪽이 다른 쪽에 뜻을 뒤집는 접두사를 붙인 꼴 */
export function sameFamily(a, b) {
  const x = inflectionKey(a)
  if (!x || !inflectionKey(b)) return false
  if (x === inflectionKey(b)) return true
  const keys = new Set(familyKeys(a))
  return familyKeys(b).some((k) => keys.has(k))
}

/**
 * 단어장의 표제어를 어족으로 묶는다. **단어장에 있는 것으로만** 본다.
 *   - 굴절형만 다른 표제어 (inflectionKey)
 *   - 어간이 같은 표제어, 한쪽이 다른 쪽에 un- 같은 접두사를 붙인 표제어 (familyKeys)
 *   - 한 표제어가 다른 표제어의 파생어 칸에 실려 있는 경우 — 어간이 바뀌는 쌍도 단어장이 알려 준다
 * 묶음은 이어진다(A–B, B–C 면 셋이 한 어족).
 *
 * @param {Array} rows 단어장의 줄
 * @returns {Map<object, object>} 줄 → 그 어족을 대표하는 줄. 혼자인 표제어는 담지 않는다
 */
export function wordFamilies(rows) {
  const list = (rows || []).filter((r) => r?.headword)
  const parent = new Map(list.map((r) => [r, r]))
  const find = (r) => {
    let root = r
    while (parent.get(root) !== root) root = parent.get(root)
    return root
  }
  const union = (a, b) => {
    const x = find(a)
    const y = find(b)
    if (x !== y) parent.set(y, x)
  }

  const firstWith = new Map()
  const link = (key, row) => {
    if (firstWith.has(key)) union(firstWith.get(key), row)
    else firstWith.set(key, row)
  }
  for (const row of list) {
    const exact = inflectionKey(row.headword)
    if (exact) link(`same:${exact}`, row)
    for (const key of familyKeys(row.headword)) link(`stem:${key}`, row)
  }
  const byHeadword = new Map(list.map((r) => [inflectionKey(r.headword), r]))
  for (const row of list) {
    for (const d of row.derivatives || []) {
      const other = byHeadword.get(inflectionKey(d?.word))
      if (other && other !== row) union(other, row)
    }
  }

  const size = new Map()
  for (const row of list) size.set(find(row), (size.get(find(row)) || 0) + 1)
  return new Map(list.filter((r) => size.get(find(r)) > 1).map((r) => [r, find(r)]))
}

/* ------------------------------------------------------------------ */
/* PART I 채점 참고 — 자리 말이 든 표제어의 지문 원문 형태              */
/* ------------------------------------------------------------------ */

const POSSESSIVES = new Set(['my', 'your', 'his', 'her', 'its', 'our', 'their'])
const REFLEXIVES = new Set(['myself', 'yourself', 'himself', 'herself', 'itself', 'ourselves', 'yourselves', 'themselves'])

/**
 * 표제어의 낱말이 자리 말이면 어떤 자리인지. 자리 말이 아니면 빈 문자열.
 *   one's · someone's            → possessive (소유격 한 낱말 — your · her · anyone's)
 *   oneself                      → reflexive  (재귀대명사 한 낱말)
 *   someone · something · A · B  → any        (아무 말 — 여러 낱말일 수 있다). 한글 자리표시(형용사 · 동사원형)도 여기 든다
 * A · B 는 대문자일 때만 자리 말이다. 표제어는 소문자로 적으므로 관사 a 와 갈린다.
 */
function slotOf(token) {
  const text = String(token || '').replace(/’/g, "'")
  const low = text.toLowerCase()
  if (/^(?:one|someone|somebody)'s$/.test(low)) return 'possessive'
  if (low === 'oneself') return 'reflexive'
  if (/^(?:someone|somebody|something)$/.test(low) || /^[A-C]$/.test(text) || /[가-힣]/.test(text)) return 'any'
  return ''
}

/** 표제어에 자리 말이 있는지 — hold one's ground · pride oneself on · set A apart */
export const hasSlot = (headword) => String(headword || '').trim().split(/\s+/).some((w) => slotOf(w))

/** "아무 말" 자리 하나에 들어가는 낱말 수의 상한 */
const ANY_MAX = 4

const BE_FORMS = ['am', 'is', 'are', 'was', 'were', 'been', 'being']
/** 동사 앞에 서는 말 — be · have · do · get 의 꼴과 조동사. 수동태 · 완료형의 앞머리다 (was set apart · has been held accountable) */
const AUXILIARIES = new Set(
  ['be', ...BE_FORMS, 'have', 'has', 'had', 'having', 'do', 'does', 'did', 'get', 'gets', 'got', 'getting'].concat(
    ['will', 'would', 'can', 'could', 'may', 'might', 'shall', 'should', 'must']
  )
)

/**
 * 저장된 지문 속 형태의 맨 앞 낱말이 표제어 맨 앞 낱말(굴절하는 동사)의 불규칙 변화일 수 있는지.
 * 불규칙 변화는 글자로 원형을 알 수 없어 **첫 글자가 같으면** 받는다 (hold · held, take · took, make · made). be 는 첫 글자도 달라 따로 받는다.
 * 동사 앞에 서는 말(AUXILIARIES)은 동사 자리가 아니다 — 받으면 수동태(is taken for granted — 표제어 take A for granted)의 과거분사가
 * 자리 말 A 를 채운 것으로 읽힌다. 표제어가 그런 동사로 시작할 때만(have A in common · had …) 받는다.
 */
function irregularOf(head, word) {
  const h = head.toLowerCase()
  const w = word.toLowerCase()
  if (h === 'be') return BE_FORMS.includes(w)
  if (AUXILIARIES.has(w) && !AUXILIARIES.has(h)) return false
  return h[0] === w[0]
}

/**
 * 표제어의 낱말을 글의 낱말에 차례로 맞춰 보는 도구 — 자리 말은 채워 가며, 자리 말이 아닌 낱말은 하나도 빠짐없이.
 *   소유격 · 재귀 자리는 한 낱말, "아무 말" 자리는 1~ANY_MAX 낱말을 받는다.
 *   자리 말이 아닌 낱말은 굴절형까지 같은 낱말로 본다 (묵음 e 포함. 불규칙 변화는 글자로 알 수 없다).
 *
 * match(p, at, whole, looseHead) — p 번째 표제어 낱말부터 at 번째 글 낱말에 맞춰 본다. 끝까지 맞으면 마지막으로 쓴 글 낱말의 번호, 아니면 -1.
 *   whole 이면 글의 낱말을 남김없이 다 써야 맞은 것이다 (글 전체가 표제어를 채운 꼴인지 볼 때).
 *   looseHead 면 맨 앞 낱말을 불규칙 변화까지 받는다 (irregularOf) — 그 글이 이 표제어의 지문 속 형태임을 알 때만 쓴다.
 */
function slotMatcher(headword, text) {
  const parts = headword.split(/\s+/).map((part) => ({ text: part, slot: slotOf(part) }))
  const words = tokenize(text).filter((t) => t.isWord)
  const fits = (part, word) => {
    const w = word.toLowerCase().replace(/’/g, "'")
    if (part.slot === 'possessive') return POSSESSIVES.has(w) || w.endsWith("'s")
    if (part.slot === 'reflexive') return REFLEXIVES.has(w)
    if (w === part.text.toLowerCase()) return true
    // 굴절형 — 묵음 e 를 뗀 열쇠도 본다 (pride · prided, deprive · depriving). findInflected 와 같은 기준이다
    const key = inflectionKey(part.text)
    return Boolean(key) && [key, silentEKey(key)].includes(inflectionKey(word))
  }
  const match = (p, at, whole = false, looseHead = false) => {
    if (p === parts.length) return !whole || at === words.length ? at - 1 : -1
    if (at >= words.length) return -1
    if (parts[p].slot !== 'any') {
      const ok = fits(parts[p], words[at].text) || (looseHead && p === 0 && !parts[p].slot && irregularOf(parts[p].text, words[at].text))
      return ok ? match(p + 1, at + 1, whole, looseHead) : -1
    }
    for (let n = 1; n <= ANY_MAX; n += 1) {
      const end = match(p + 1, at + n, whole, looseHead)
      if (end !== -1) return end
    }
    return -1
  }
  return { parts, words, match }
}

/**
 * 자리 말을 채워 가며 표제어가 문장의 어디에 나오는지 찾는다. 찾으면 문장에 나온 그대로의 글, 없으면 빈 문자열.
 * 양끝이 "아무 말" 자리면 어디까지가 그 말인지 글자로 알 수 없어 찾지 않는다 — 잘린 글을 정답이라 싣는 것보다 안 싣는 편이 낫다.
 */
function fillSlots(headword, sentence) {
  const { parts, words, match } = slotMatcher(headword, sentence)
  if (parts[0].slot === 'any' || parts[parts.length - 1].slot === 'any') return ''
  for (let start = 0; start < words.length; start += 1) {
    const end = match(0, start)
    if (end !== -1) return sentence.slice(words[start].start, words[end].end)
  }
  return ''
}

/**
 * 저장된 지문 속 형태(surface)가 표제어의 **자리 말을 모두 채운 꼴**인지 — fillSlots 와 같은 기준을 surface 에 댄다.
 * surface 의 낱말을 남김없이 써서 표제어의 낱말(자리 말은 채운 말로)과 하나씩 맞아야 한다. 그래서
 *   - 낱말 수가 표제어보다 적은 꼴 (수동태라 A · B 가 빠진 `regarded as` — 표제어는 `regard A as B`)
 *   - 자리 말이 아닌 낱말이 빠진 꼴
 * 은 채운 꼴이 아니다. 그런 꼴을 "지문 원문도 정답" 으로 실으면 표제어의 일부만 쓴 답을 맞다고 하게 된다.
 *
 * surface 는 그 표제어가 지문에 나온 자리라는 것이 이미 보장돼 있다. 그래서 fillSlots 와 달리
 *   - 양끝의 "아무 말" 자리도 받는다 (어디까지인지를 surface 가 정해 준다)
 *   - 맨 앞 낱말은 불규칙 변화까지 받는다 (held their ground · made it their business) — irregularOf
 */
function fillsEverySlot(headword, surface) {
  return slotMatcher(headword, surface).match(0, 0, true, true) !== -1
}

/**
 * 자리 말이 든 표제어가 지문에서 실제로 쓰인 형태 — `hold one's ground` 가 지문에는 `hold their ground` 로 나온다.
 *
 * PART I 은 우리말을 보고 표제어를 쓰는 문항인데, 학생은 지문에서 채워진 형태로 익혔다. 그렇게 쓴 답도 맞다 —
 * 정답해설의 채점 참고에 "○○(지문 원문)도 정답" 으로 싣는다.
 *
 * 1. 표제어를 고를 때 저장한 지문 속 형태(surface)가 표제어와 다르고 출처 문장에 그대로 있으면 그것이다 —
 *    단, **자리 말을 모두 채운 꼴일 때만** (fillsEverySlot). 수동태로 쓰여 자리 말이 빠진 꼴은 싣지 않는다
 * 2. 없으면 출처 문장에서 자리 말을 채워 찾는다 — 숨김 시트가 빠진 단어장은 surface 가 표제어와 같다
 * 자리 말이 없는 표제어, 출처 문장이 없는 줄, 찾지 못한 줄은 빈 문자열이다 (채점 참고에 넣지 않는다).
 *
 * @param {{headword, surface?, sentence?}} row 단어장의 줄
 * @returns {string} 지문에 나온 그대로의 형태
 */
export function passageForm(row) {
  const head = String(row?.headword || '').trim()
  const sentence = String(row?.sentence || '')
  if (!head || !sentence || !hasSlot(head)) return ''
  const plain = (s) => String(s || '').replace(/\s+/g, ' ').trim().toLowerCase()
  const surface = String(row.surface || '').trim()
  const stored = surface && plain(surface) !== plain(head) && fillsEverySlot(head, surface) && findWholeWord(sentence, surface)
  const found = stored || fillSlots(head, sentence)
  return found && plain(found) !== plain(head) ? found : ''
}

/* ------------------------------------------------------------------ */
/* PART IV 해설 — 정답 형태의 이름과 근거                               */
/* ------------------------------------------------------------------ */

/**
 * PART IV 정답 형태의 이름. 프롬프트가 이 가운데서 고르게 하고, 받은 뒤 정답 글자와 맞는지 견준다.
 * 과거형 · 과거분사, 현재분사 · 동명사는 글자가 같아 문장을 읽어야 갈린다 — 그래서 코드(verbForm)가 아니라 AI 가 정한다.
 */
export const VERB_FORM_NAMES = ['동사원형', '3인칭 단수 현재', '현재형', '과거형', '과거분사', '현재분사', '동명사']

/**
 * 글자로 가른 형태(quizAllocate 의 verbForm)마다 맞는 형태 이름. AI 가 적은 이름이 여기서 벗어나면 정답과 어긋난 설명이다
 * (정답이 depletes 인데 "과거형" 이라고 적는 경우). 불규칙 변화는 글자로 알 수 없어 견주지 않는다.
 */
const FORM_NAMES_BY_SHAPE = {
  base: ['동사원형', '현재형'],
  third: ['3인칭 단수 현재'],
  ing: ['현재분사', '동명사'],
  ed: ['과거형', '과거분사'],
}

/**
 * AI 가 적은 형태 이름이 정답 글자와 맞는지.
 * @param {string} shape verbForm 의 결과 (base · third · ing · ed · irregular)
 * @param {string} name AI 가 적은 형태 이름
 */
export function formNameFits(shape, name) {
  const allowed = FORM_NAMES_BY_SHAPE[shape]
  return !allowed || allowed.includes(String(name || '').trim())
}

/** 정답해설 · 화면에 싣는 형태 근거 한 줄 — `3인칭 단수 현재 (주어 Blue light 가 단수)`. 근거가 없으면 이름만. */
export function formNote(item) {
  const form = String(item?.form || '').trim()
  const basis = String(item?.basis || '').trim()
  if (!form) return ''
  return basis ? `${form} (${basis})` : form
}

/**
 * PART IV 문항마다 정답해설에 실을 형태 근거 한 줄. { [rowId]: '3인칭 단수 현재 (주어 Blue light 가 단수)' }
 * 형태 근거 없이 만든 예전 시험지나 실패한 결과면 빈 객체다 — 그때 정답해설에는 형태 줄이 빠진다.
 * @param {{items?: Array<{id, form, basis}>}} result PART IV 형태 근거 결과 (gen.byPart.IV.result)
 */
export function partFourNotes(result) {
  const notes = {}
  for (const c of result?.items || []) {
    const note = formNote(c)
    if (note) notes[String(c.id)] = note
  }
  return notes
}

/**
 * PART IV — **이 문장만으로는 정답 말고도 문법상 맞는 다른 시제 · 수의 꼴.** { [rowId]: ['그 꼴', …] } — 그런 꼴이 있는 문항만.
 *
 * 정답은 지문에 나온 형태다. 지문에서는 앞 문장이 시제를 정해 주지만 시험지에는 문장 하나만 실려, 시간 표현도 다른 동사도 없는 문장은
 * 과거형이 정답이어도 현재형이 그대로 들어간다 — 그렇게 쓴 학생을 틀렸다고 할 수 없다. 문장을 읽어야 알 수 있는 일이라
 * 형태 근거를 만들 때 AI 가 함께 적는다 (others). 정답과 같은 글자 · 겹친 말 · 빈 값 · 글자가 아닌 값은 버린다.
 * 그 칸 없이 만든 예전 시험지나 실패한 결과면 빈 객체다 (짚을 것이 없다).
 *
 * @param {{items?: Array<{id, others?: string[]}>}} result PART IV 형태 근거 결과 (gen.byPart.IV.result)
 * @param {Array<{rowId, answer}>} items PART IV 문항 (buildPartIV 의 items)
 */
export function partFourOthers(result, items) {
  const answerOf = new Map((items || []).map((it) => [String(it.rowId), String(it.answer || '').trim().toLowerCase()]))
  const out = {}
  for (const c of result?.items || []) {
    const seen = new Set([answerOf.get(String(c?.id)) || ''])
    const forms = []
    for (const raw of Array.isArray(c?.others) ? c.others : []) {
      const form = typeof raw === 'string' ? raw.trim() : ''
      if (!form || seen.has(form.toLowerCase())) continue
      seen.add(form.toLowerCase())
      forms.push(form)
    }
    if (forms.length) out[String(c.id)] = forms
  }
  return out
}

/**
 * 그런 문항에 화면이 붙이는 한 줄. 지문의 바로 앞 문장을 붙이면 시제 · 수가 정해질 수 있다 — 붙이는 것은 이미 있는 처리다(앞뒤 문장 붙이기).
 * 문장을 붙인 뒤에는 경고가 아니라 확인할 일로 알린다: 붙인 글로 정해지는지는 코드가 알 수 없다.
 *
 * @param {string[]} [others] partFourOthers 의 한 칸
 * @param {{attached?: boolean, atStart?: boolean, atEnd?: boolean}} [state] attached — 앞이나 뒤 문장을 붙여 두었다.
 *   atStart · atEnd — 붙일 앞 · 뒤 문장이 없다 (지문의 첫 · 끝 문장이거나, 지문 없이 단어장만 불러왔다)
 * @returns {{ open: boolean, text: string } | null} open — 아직 문장을 붙이지 않았다 (노란 줄로 짚는다). 다른 꼴이 없으면 null
 */
export function openFormNote(others, { attached = false, atStart = false, atEnd = false } = {}) {
  const forms = (others || []).join(' · ')
  if (!forms) return null
  const head = `이 문장만으로는 ${forms} 도 문법상 맞습니다`
  if (attached) return { open: false, text: `${head} — 문장을 붙여 두었습니다. 붙인 글로 시제 · 수가 정해지는지 확인하세요.` }
  const fix = !atStart
    ? '앞 문장을 붙여 시제 · 수가 정해지게 하세요.'
    : !atEnd
      ? '지문의 첫 문장이라 앞 문장이 없습니다. 뒤 문장을 붙이거나 배정을 다시 해 보세요.'
      : '붙일 앞뒤 문장이 없습니다. 배정을 다시 하거나, 그 꼴도 정답으로 인정할지 정해 두세요.'
  return { open: true, text: `${head} — ${fix}` }
}

/* ------------------------------------------------------------------ */
/* PART III 파생어 문항 — 어미와 파생 방식                              */
/* ------------------------------------------------------------------ */

/**
 * 파생 어미를 **계열**로 묶는다.
 *
 * 글자 그대로 비교하면 assumption(-ption)과 evolution(-ution)이 다른 어미로 보인다.
 * 하지만 학생 눈에는 둘 다 같은 -tion 명사화이고, 보기를 베끼는 것만으로 풀린다.
 * 명세가 `assume : assumption = perceive : perception` 을 막는 이유가 이것이다.
 * 그래서 철자가 아니라 파생 방식이 같은지를 본다.
 *
 * 앞에 놓인 것이 먼저 걸린다 — -ment 가 -ent 보다, -al 이 -ic 보다 앞이다
 * (rhetorical 은 rhetoric 에 -al 을 붙인 말이라 archival 과 같은 계열이어야 한다).
 */
const FAMILY = [
  [/(?:ation|ition|ution|ption|ction|sion|tion)$/, '-tion 명사화'],
  [/(?:ability|ibility|ity|ety)$/, '-ity 명사화'],
  [/(?:ancy|ency|ance|ence)$/, '-ance 명사화'],
  [/ment$/, '-ment 명사화'],
  [/ness$/, '-ness 명사화'],
  // -ship · -hood · -dom 은 서로 다른 어미다. 예전에는 한 계열로 묶어 childhood : apprenticeship 이 "같은 어미" 로 걸렸다 —
  // 베껴서는 풀리지 않는 문항이고, 걸리면 이제 다시 만들기까지 하므로 따로 둔다
  [/ship$/, '-ship 명사화'],
  [/hood$/, '-hood 명사화'],
  [/dom$/, '-dom 명사화'],
  [/ism$/, '-ism 명사화'],
  [/(?:ician|ian)$/, '-ian 명사'],
  [/(?:ist|er|or)$/, '행위자 명사'],
  [/age$/, '-age 명사화'],
  [/ure$/, '-ure 명사화'],
  [/th$/, '-th 명사화'],
  [/(?:able|ible)$/, '-able 형용사'],
  [/ive$/, '-ive 형용사'],
  [/(?:ial|ual|al)$/, '-al 파생'],
  [/(?:ical|ic)$/, '-ic 형용사'],
  [/(?:ious|eous|ous)$/, '-ous 형용사'],
  [/ful$/, '-ful 형용사'],
  [/less$/, '-less 형용사'],
  [/(?:ary|ory)$/, '-ary 형용사'],
  [/(?:ant|ent)$/, '-ant 파생'],
  [/ish$/, '-ish 형용사'],
  [/(?:ize|ise|ify|ate|en)$/, '동사화'],
  [/(?:ally|ly)$/, '-ly 부사화'],
  [/y$/, '-y 파생'],
]

const lower = (word) => String(word || '').toLowerCase().trim()

/** 어근이 3자 미만으로 남으면 어미로 보지 않는다 (age 자체가 -age 가 되는 것을 막는다). */
export function suffixOf(word) {
  const w = lower(word)
  for (const [re, family] of FAMILY) {
    const m = w.match(re)
    if (m && w.length - m[0].length >= 3) return family
  }
  return ''
}

/**
 * from 에서 to 가 어떻게 만들어졌는지 — 어미를 붙였는지(+) 뗐는지(-), 어느 계열인지.
 *   decide → decision  `+-tion 명사화`     archival → archive  `--al 파생`     rhetorical → rhetoric  `--al 파생`
 *
 * 두 낱말의 공통 앞부분을 떼고 남은 꼬리로 방향을 정한다. 묵음 e 하나만 남은 꼬리는 없는 것으로 본다
 * (archival → archive 는 -al 을 뗀 것이지 e 를 붙인 것이 아니다). 계열은 긴 쪽 낱말의 어미로 본다.
 * 계열을 모르는 어미는 꼬리 글자 그대로 쓴다. 같은 낱말이면 빈 문자열.
 */
export function derivationKind(from, to) {
  const a = lower(from)
  const b = lower(to)
  if (!a || !b || a === b) return ''
  let i = 0
  while (i < a.length && i < b.length && a[i] === b[i]) i += 1
  const tail = (w) => (w.slice(i) === 'e' ? '' : w.slice(i))
  const cut = tail(a)
  const added = tail(b)
  return added.length >= cut.length ? `+${suffixOf(b) || `-${added}`}` : `-${suffixOf(a) || `-${cut}`}`
}

/**
 * 한쪽이 다른 쪽에 어미만 붙이거나 뗀 꼴인지 — logical · logic, structural · structure (묵음 e · y 는 눈감는다).
 * 어간까지 바뀌는 쌍(erosion · erode, angrily · anger)은 아니다. 그런 쌍은 방식을 베껴도 답이 나오지 않는다.
 */
export function affixOnly(x, y) {
  const a = lower(x)
  const b = lower(y)
  if (!a || !b || a.length === b.length) return false
  const [short, long] = a.length < b.length ? [a, b] : [b, a]
  const stem = short.replace(/[ey]$/, '')
  return stem.length >= 3 && long.startsWith(stem)
}

/** 파생 방식을 사람이 읽는 말로 — `+-tion 명사화` → "-tion 명사화 붙이기", `--al 파생` → "-al 파생 떼기" */
export function kindLabel(kind) {
  const k = String(kind || '')
  return k ? `${k.slice(1)} ${k[0] === '+' ? '붙이기' : '떼기'}` : ''
}

/**
 * 두 낱말의 끝이 같은지. 같으면 어떻게 같은지를 돌려준다 ("-tion 명사화" · "-ture 로 끝남"), 다르면 빈 문자열.
 * 계열이 같거나(assumption · evolution), 계열을 모르더라도 끝 세 글자 이상이 같으면(culture · structure) 같은 끝이다.
 */
export function sameEnding(x, y) {
  const a = lower(x)
  const b = lower(y)
  if (!a || !b || a === b) return ''
  const family = suffixOf(a)
  if (family && family === suffixOf(b)) return family
  let n = 0
  while (n < a.length && n < b.length && a[a.length - 1 - n] === b[b.length - 1 - n]) n += 1
  // 한 낱말이 통째로 다른 낱말의 끝이면(act · react) 어미가 같은 것이 아니다
  return n >= 3 && n < a.length && n < b.length ? `-${a.slice(-n)} 로 끝남` : ''
}

/**
 * adverb 가 base 에 -ly 만 붙인 꼴인지 — quick · quickly. 철자가 바뀌는 꼴도 같은 것으로 본다:
 * happy · happily (y → i), simple · simply (-le → -ly), basic · basically (-ic + -ally), true · truly (e 탈락), full · fully (-ll + -y).
 *
 * "단순 -ly 파생" 은 양쪽 방향 모두다 — 표제어에 -ly 를 붙인 부사가 정답이어도, 표제어(-ly 부사)에서 -ly 만 뗀 말이 정답이어도
 * 관계를 몰라도 -ly 를 붙이거나 떼어 맞힌다. 어느 쪽이 표제어인지는 부르는 쪽이 정한다.
 */
export function lyOnly(adverb, base) {
  const a = lower(adverb)
  const b = lower(base)
  if (!b || a === b || !a.endsWith('ly')) return false
  return [`${b}ly`, `${b.replace(/y$/, 'i')}ly`, `${b.replace(/le$/, '')}ly`, `${b}ally`, `${b.replace(/e$/, '')}ly`, `${b.replace(/ll$/, 'l')}ly`].includes(a)
}

/**
 * 표제어의 파생어 후보로 정답을 만들 때 나올 수 있는 파생 방식들.
 * 단순 -ly 파생(-ly 로 끝나는 후보 · 표제어에서 -ly 만 뗀 후보)은 정답으로 쓰지 않으므로(checkIII), 다른 후보가 있으면 셈에서 뺀다.
 * @param {string} headword
 * @param {string[]} words 파생어 후보. `archive (명)` 처럼 품사가 붙어 있어도 된다
 * @returns {Set<string>}
 */
export function answerKinds(headword, words) {
  const list = (words || []).map((w) => String(w || '').replace(/\s*\([^)]*\)\s*$/, '').trim()).filter(Boolean)
  const usable = list.filter((w) => !/ly$/i.test(w) && !lyOnly(headword, w))
  return new Set((usable.length ? usable : list).map((w) => derivationKind(headword, w)).filter(Boolean))
}

/**
 * 단어장 파생어가 단순 -ly 파생뿐인 표제어인지 — 파생어 문항으로 내면 정답이 관계를 몰라도 -ly 를 붙이거나 떼어 맞는 말이 된다.
 * 배정에서 파생어 문항 후보를 고를 때 뒤로 미룬다 (quizAllocate). 두 방향을 모두 본다.
 *   - 파생어가 -ly 부사 — 정답이 형용사에 -ly 만 붙인 부사가 된다. 품사가 적혀 있으면 부사일 때만 센다 (friendly 는 형용사다)
 *   - 표제어가 -ly 부사이고 파생어가 거기서 -ly 만 뗀 말 — 정답이 -ly 만 뗀 형용사가 된다. 표제어의 품사가 적혀 있으면 부사일 때만 센다
 * 파생어 가운데 하나라도 다른 어미면 해당 없다 (그 말을 정답으로 낼 수 있다). 파생어가 없는 표제어도 해당 없다.
 */
export function onlyLyAdverbs(row) {
  const list = (row?.derivatives || []).filter((d) => String(d?.word || '').trim())
  const adverbHead = !row?.pos || row.pos === '부'
  const simple = (d) => {
    const word = String(d.word).trim()
    return (/ly$/i.test(word) && (!d.pos || d.pos === '부')) || (adverbHead && lyOnly(row?.headword, word))
  }
  return list.length > 0 && list.every(simple)
}

/** 두 표제어가 어느 후보를 골라도 같은 방식의 정답밖에 못 내는지 (둘 다 -al 을 떼는 말뿐일 때) */
export const forcedSameKind = (a, b) => a.size === 1 && b.size === 1 && [...a][0] === [...b][0]

/**
 * PART III 파생어 문항의 가드레일 — `A : B = C : ___` 에서 보기를 베껴 풀리거나, 두 문항이 같은 유형이면 걸린다.
 *
 * 1. B 와 정답의 끝이 같다 — `assume : assumption = perceive : perception` (둘 다 -tion)
 * 2. A → B 와 C → 정답이 같은 어미를 똑같이 붙이거나 뗀다 — `logical : logic = structural : structure`
 *    (끝은 달라도 둘 다 -al 만 뗀다). 어미만 붙이거나 뗀 쌍(affixOnly)끼리만 본다 — 품사 관계가 같은 것은 문항의 조건이고,
 *    어간까지 바뀌는 `angrily : anger = magnetically : magnetism` 은 방식을 베껴도 풀리지 않는다.
 * 3. 두 파생어 문항의 정답이 같은 방식으로 만들어진다 — 16번 archival → archive, 17번 rhetorical → rhetoric
 *    (완성반 Week 02 검수: "둘 다 형용사에서 -al 을 떼어 바탕 명사를 만드는 같은 유형"). 유형이 겹치는지를 보는 것이라
 *    어간이 바뀌어도 같은 유형으로 친다 (erosion → erode, dissolution → dissolve 는 둘 다 -tion 명사에서 동사).
 *
 * 프롬프트로도 걸지만 AI 가 늘 지키지는 않는다. 받은 뒤 여기서 세고, 걸리면 걸린 내용을 알려 다시 만든다
 * (quizClient). 3번은 표제어를 고르는 단계에서도 막는다(quizAllocate) — 후보가 그것뿐이면 다시 만들어도 같다.
 *
 * @param {Array} items PART III 결과의 문항
 * @param {{derivative?: Array<{id, headword, derivatives: string[]}>}} [payload] 재료. 주면 3번이 다시 만들어 풀리는지 가린다
 * @returns {Array<{ text: string, fixable: boolean }>} fixable — 같은 재료로 다시 만들면 풀릴 수 있다
 */
export function derivativeGuard(items, payload) {
  const list = (items || [])
    .map((it, index) => ({ it, no: 16 + index }))
    .filter(({ it }) => it?.kind === 'derivative' && it.headword && it.answer)
  const out = []

  for (const { it } of list) {
    const ending = sameEnding(it.right, it.answer)
    const own = derivationKind(it.headword, it.answer)
    if (ending) {
      out.push({ fixable: true, text: `${it.headword} — 보기(${it.right})와 정답(${it.answer})이 둘 다 ${ending}` })
    } else if (own && own === derivationKind(it.left, it.right) && affixOnly(it.left, it.right) && affixOnly(it.headword, it.answer)) {
      out.push({
        fixable: true,
        text: `${it.headword} — 보기(${it.left} : ${it.right})와 정답(${it.headword} : ${it.answer})이 같은 방식(${kindLabel(own)})이라 베끼면 풀림`,
      })
    }
  }

  const candidates = new Map((payload?.derivative || []).map((p) => [String(p.id), answerKinds(p.headword, p.derivatives)]))
  for (let i = 0; i < list.length; i += 1) {
    for (let j = i + 1; j < list.length; j += 1) {
      const a = list[i]
      const b = list[j]
      const kind = derivationKind(a.it.headword, a.it.answer)
      if (!kind || kind !== derivationKind(b.it.headword, b.it.answer)) continue
      const ka = candidates.get(String(a.it.id))
      const kb = candidates.get(String(b.it.id))
      out.push({
        // 두 표제어의 후보가 그 방식뿐이면 다시 만들어도 같다 — 표제어를 바꿔야 한다(배정 다시 하기)
        fixable: !(ka && kb && forcedSameKind(ka, kb)),
        text: `${a.no}번 · ${b.no}번 — 두 파생어 문항이 같은 유형 (둘 다 ${kindLabel(kind)}: ${a.it.headword} → ${a.it.answer}, ${b.it.headword} → ${b.it.answer})`,
      })
    }
  }
  return out
}

/**
 * PART III 문항에서 인정하는 정답. 힌트로 여러 말이 인정되면 모두다 — `previous · prior · preceding`.
 * 예전 결과(accepted 없음)는 AI 정답 하나다.
 */
export function partThreeAnswers(it) {
  return Array.isArray(it?.accepted) && it.accepted.length ? it.accepted : [it?.answer].filter(Boolean)
}
