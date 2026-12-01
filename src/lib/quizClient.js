/**
 * 시험지 PART II · III · V · VI 를 동시에 만들고, 받은 결과를 코드로 검사한다.
 *
 * 네 PART 는 서로 의존이 없어 기다릴 이유가 없다. 순차로 돌리면 네 배 걸린다.
 *
 * 규칙은 프롬프트로 걸지만 AI 가 늘 지키지는 않는다. 특히 PART III 의 어미 패턴 차단은
 * 어겨도 문장이 멀쩡해 보여서 눈으로는 놓치기 쉽다. 그래서 받은 뒤 여기서 다시 센다.
 * 검사는 막지 않고 알리기만 한다 — 고칠지는 화면에서 사람이 정한다.
 */

import { inflectionKey, findInflected, findWholeWord } from './duplicates.js'
import { apiBase } from './aiClient.js'
import { countWords, shuffleChoices, buildPartI, buildPartIV, blankOut } from './quizBuild.js'
import { verbForm } from './quizAllocate.js'
import {
  VERB_FORM_NAMES,
  formNameFits,
  isBeyondExamDistractor,
  storyPatternIssues,
  uniqueHint,
  HINT_MAX,
  partThreeAnswers,
  neutralArticles,
  STORY_OPENINGS,
  STORY_ENDINGS,
  CHOICE_ROLES,
  derivativeGuard,
  storyNames,
  sameFamily,
  lyOnly,
} from './quizRules.js'

/**
 * AI 를 부르는 PART. I 은 단어장으로 조립되고 AI 는 다른 낱말로 읽힐 여지만 점검한다
 * (Week 03 검수: "다르게" 는 differently 로 쓴다). IV 도 문항은 코드가 조립하고, AI 는 정답 형태의 근거만 적는다
 * (실력반 Week 01 검수: 정답해설에 "동사원형 (조동사 can 뒤)" 같은 형태 근거). II · III · V · VI 는 AI 가 만든다.
 */
export const QUIZ_PARTS = ['I', 'II', 'III', 'IV', 'V', 'VI']

async function post(body) {
  // 브라우저는 같은 출처, node 점검 도구는 VOCA_API_BASE (aiClient 와 같은 규칙)
  const res = await fetch(`${apiBase()}/api/ai/quiz`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
  })
  const data = await res.json().catch(() => ({ error: '응답을 해석할 수 없습니다.' }))
  if (!res.ok) throw new Error(data.error || `요청 실패 (${res.status})`)
  return data
}

/* ------------------------------------------------------------------ */
/* 재료 만들기 — rows 를 프롬프트가 기대하는 모양으로                    */
/* ------------------------------------------------------------------ */

const words = (list) => (list || []).map((d) => d.word).filter(Boolean)
const withPos = (list) => (list || []).map((d) => (d.pos ? `${d.word} (${d.pos})` : d.word)).filter(Boolean)

const basic = (row) => ({ id: row.id, headword: row.headword, pos: row.pos, meaning: row.meaning })

/** 후보 가운데 PART IV 문장에 (굴절형으로라도) 나오는 말 — 정답으로 고르면 PART IV 가 답을 보여준다 */
const shownIn = (sentences, candidates) =>
  candidates.map((w) => w.replace(/\s*\([^)]*\)$/, '')).filter((w) => sentences.some((s) => findInflected(w, s)))

/**
 * @param {object} meanings PART I 에서 사람이 좁혀 바꾼 뜻 { [rowId]: '차등적으로' }
 * @param {{avoidNames?: string[]}} [options] avoidNames — 최근 시험지 이야기에 나온 이름 (recentStoryNames). PART VI 가 다시 쓰지 않게 한다
 */
export function buildPayloads(parts, startNo = 31, meanings = {}, { avoidNames = [] } = {}) {
  const ivSentences = parts.IV.map((r) => r.sentence || '')
  // PART I 정답은 학생이 쓰는 말이다. 다른 PART 의 글에 나오면 답이 드러난다
  const partIAnswers = parts.I.map((r) => r.headword).filter(Boolean)
  const withAvoid = (item, list) => ({ ...item, avoid: shownIn(ivSentences, list) })
  return {
    I: {
      items: buildPartI(parts.I, 1, meanings).map((q) => ({
        id: q.rowId,
        no: q.no,
        prompt: q.prompt,
        answer: q.answer,
        pos: q.pos,
        synonyms: q.synonyms,
      })),
    },
    // 정답마다 단어장 유의어 · 파생어를 함께 넘긴다 — 끼워 넣는 보기(distractor)로 쓰면 안 되는 말이다
    II: { items: parts.II.map((r) => ({ ...basic(r), synonyms: words(r.synonyms), derivatives: words(r.derivatives) })) },
    III: {
      derivative: parts.III.derivative.map((r) => withAvoid({ ...basic(r), derivatives: withPos(r.derivatives) }, withPos(r.derivatives))),
      synonym: parts.III.synonym.map((r) => withAvoid({ ...basic(r), synonyms: words(r.synonyms) }, words(r.synonyms))),
      antonym: parts.III.antonym.map((r) => withAvoid({ ...basic(r), antonyms: words(r.antonyms) }, words(r.antonyms))),
    },
    // 형태의 근거는 문항 자신의 문장에 있다 — 화면에서 붙이는 앞뒤 문장과는 상관없어 출처 문장만 보낸다
    IV: {
      items: buildPartIV(parts.IV).items.map((it) => ({
        id: it.rowId,
        no: it.no,
        sentence: blankOut(it.sentence, it.answer),
        answer: it.answer,
        base: it.base,
      })),
    },
    V: {
      items: parts.V.map((r) => ({ ...basic(r), synonyms: words(r.synonyms), antonyms: words(r.antonyms) })),
      avoid: partIAnswers,
    },
    VI: {
      items: parts.VI.map(basic),
      startNo,
      // 이야기의 도입 · 마무리 틀을 매번 다르게 고른다 (Week 07~09 가 모두 같은 틀이었다)
      opening: Math.floor(Math.random() * STORY_OPENINGS.length),
      ending: Math.floor(Math.random() * STORY_ENDINGS.length),
      avoid: partIAnswers,
      // 최근 시험지 이야기에 나온 이름. 보관된 시험지가 없으면 칸을 두지 않는다
      ...(avoidNames.length ? { names: avoidNames } : {}),
    },
  }
}

/**
 * PART III 유의어 · 반의어 문항의 첫 글자 힌트(두 글자까지)와 인정할 정답을 정한다.
 * 같은 관계가 되는 다른 말은 AI 가 rivals 에 적은 것과 단어장의 같은 칸 후보를 합쳐 본다.
 * 받은 결과를 고쳐 쓴다 — 화면과 docx 가 같은 힌트 · 같은 정답을 쓰도록.
 */
export function resolveHints(result, payload) {
  const candidates = new Map()
  for (const it of payload?.synonym || []) candidates.set(String(it.id), it.synonyms || [])
  for (const it of payload?.antonym || []) candidates.set(String(it.id), it.antonyms || [])
  for (const it of result?.items || []) {
    if (it.kind !== 'synonym' && it.kind !== 'antonym') continue
    const rivals = [...(Array.isArray(it.rivals) ? it.rivals : []), ...(candidates.get(String(it.id)) || [])]
    const { hint, accepted, clash } = uniqueHint(it.answer, rivals)
    if (!hint) continue
    it.hint = hint
    it.accepted = accepted
    it.hintClash = clash
  }
  return result
}

/* ------------------------------------------------------------------ */
/* PART V — 선지 자리와 문항 순서는 코드가 정한다                       */
/* ------------------------------------------------------------------ */

/**
 * 선지마다 붙는 표시(roles)와 틀린 이유(reasons)를 선지와 같은 칸 수로 맞춘다. 받은 결과를 고쳐 쓴다.
 *
 * AI 가 한 칸을 빼고 보내면(선지 다섯에 이유 네 칸) 칸 수가 달라 선지를 섞을 때 이유가 선지를 따라가지 못한다 —
 * 섞인 선지 옆에 남의 이유가 붙고, 끝자리 오답은 이유 없이 남아 정답해설에서 빠진다. 섞기 전에 모자란 칸은 비워 채우고
 * 남는 칸은 버린다. 비어 있는 오답 이유는 검사(checkV)가 짚고, 정답해설에도 빈 채로 드러난다(wrongReasons).
 * roles 가 아예 없으면 그대로 둔다 — 검사가 "표시가 없음" 으로 짚는다.
 *
 * 정답 번호도 여기서 숫자로 바꾼다. AI 가 번호를 글자("2")로 보내면 `canReorder` 가 정수가 아니라며 그 문항을 섞지 않았다 —
 * 아무 알림 없이 AI 가 낸 자리 그대로 실렸다. 숫자로 바꿔도 못 섞는 문항(선지 밖의 번호 · 숫자가 아닌 값)은 검사가 짚는다.
 */
export function alignPartV(result) {
  for (const it of result?.items || []) {
    if (Array.isArray(it?.answers)) it.answers = it.answers.map((n) => (typeof n === 'string' && n.trim() ? Number(n) : n))
    if (!Array.isArray(it?.choices)) continue
    const fit = (list) => it.choices.map((_, k) => (Array.isArray(list) ? list[k] ?? '' : ''))
    if (Array.isArray(it.roles)) it.roles = fit(it.roles)
    it.reasons = fit(it.reasons)
  }
  return result
}

/** 0 … n-1 을 무작위로 늘어놓는다 (Fisher–Yates) */
function randomOrder(n, random) {
  const order = Array.from({ length: n }, (_, i) => i)
  for (let i = n - 1; i > 0; i -= 1) {
    const j = Math.floor(random() * (i + 1))
    ;[order[i], order[j]] = [order[j], order[i]]
  }
  return order
}

/** 선지를 다시 놓을 수 있는 문항인지 — 선지가 둘 이상이고 정답 번호가 모두 선지 안을 가리킨다 */
const canReorder = (it) =>
  Array.isArray(it?.choices) &&
  it.choices.length >= 2 &&
  Array.isArray(it.answers) &&
  it.answers.every((n) => Number.isInteger(n) && n >= 1 && n <= it.choices.length)

/** 선지를 order 순서로 다시 놓는다. 정답 번호 · 선택지 표시(roles) · 틀린 이유(reasons)가 선지를 따라간다. */
function reorderChoices(it, order) {
  const move = (list) => (Array.isArray(list) && list.length === order.length ? order.map((from) => list[from]) : list)
  const wasAnswer = new Set(it.answers)
  return {
    ...it,
    choices: move(it.choices),
    roles: move(it.roles),
    reasons: move(it.reasons),
    answers: order.map((from, to) => (wasAnswer.has(from + 1) ? to + 1 : 0)).filter(Boolean),
  }
}

/**
 * 정답 자리가 얼마나 치우쳤는지 — 낮을수록 고르다.
 * - 자리(①~⑤)마다 "그 자리가 정답인 문항 수" 가 평균에서 벗어난 만큼. ⑤ 가 매번 정답이거나 ④ 가 매번 오답이면 커진다.
 * - 정답 조합이 같은 문항 쌍(①③⑤ · ①③⑤)마다 큰 벌점.
 */
function positionBias(items) {
  const list = items.filter(canReorder)
  const width = Math.max(0, ...list.map((it) => it.choices.length))
  const counts = Array.from({ length: width }, () => 0)
  const combos = new Map()
  for (const it of list) {
    for (const n of it.answers) counts[n - 1] += 1
    const combo = [...it.answers].sort((a, b) => a - b).join('')
    combos.set(combo, (combos.get(combo) || 0) + 1)
  }
  // 평균과의 차를 정수로 센다 (자리 수를 곱해 둔다). 소수로 더하면 더하는 순서에 따라 끝자리가 달라져,
  // 점수가 같아야 할 배열 가운데 남는 정답 하나가 ① · ② 에 놓인 것만 늘 이긴다 (스모크 테스트에서 ①② 50% · ③④⑤ 40%)
  const total = counts.reduce((s, c) => s + c, 0)
  const uneven = counts.reduce((s, c) => s + (c * width - total) ** 2, 0)
  const samePairs = [...combos.values()].reduce((s, c) => s + (c * (c - 1)) / 2, 0)
  return uneven + samePairs * SAME_COMBO_PENALTY
}

/** 같은 정답 조합 한 쌍의 벌점 — 자리별 정답 수가 아무리 고르지 않아도 이보다 작다 (5문항 · 5자리면 많아야 500) */
const SAME_COMBO_PENALTY = 10000

/** 무작위 배열을 이만큼 만들어 보고 가장 고른 것을 쓴다 */
const ARRANGE_TRIES = 200

/**
 * PART V 의 선지 자리와 문항 순서를 다시 놓는다. 받은 결과를 고쳐 쓴다.
 *
 * 프롬프트로 "정답이 특정 번호에 몰리지 않게" 를 부탁해도 AI 는 매주 같은 틀을 낸다 (완성반 Week 1~12 정답해설 11개 · 55문항:
 * 26번은 8주가 정답 3개이고 그중 6주가 ①③⑤, 27번은 8주가 정답 2개이고 5주가 ②⑤, 30번은 8주가 정답 1개이고 6주가 ④.
 * ⑤ 가 정답인 문항 56% · ③ 33%). 자리를 아는 학생은 낱말을 몰라도 맞힌다. 그래서 자리는 코드가 정한다.
 *
 * - 문항마다 선지를 무작위로 섞는다. 정답 번호 · roles · reasons 가 선지를 따라간다.
 *   아무렇게나 한 번 섞으면 우연히 한 자리가 다섯 문항 내내 오답이거나 두 문항의 정답 조합이 같아질 수 있다.
 *   여러 번 섞어 보고 자리별 정답 수가 가장 고르고 같은 조합이 없는 것을 고른다 (positionBias).
 * - 문항 순서도 섞는다. AI 는 정답 3개 → 2개 → 1개 순으로 만들어 문항 번호가 정답 개수를 알려 준다.
 *
 * 복수 정답 점검(checkPartVAnswers)과 검사(checkV)는 이 뒤에 돌린다 — 둘 다 선지 번호로 말한다.
 *
 * @param {{items: Array}} result PART V 결과
 * @param {() => number} [random] 0 이상 1 미만의 난수. 점검할 때만 바꿔 넣는다.
 */
export function arrangePartV(result, random = Math.random) {
  const items = result?.items
  if (!Array.isArray(items) || !items.length) return result

  let best = null
  let bestBias = Infinity
  for (let i = 0; i < ARRANGE_TRIES; i += 1) {
    const tried = items.map((it) => (canReorder(it) ? reorderChoices(it, randomOrder(it.choices.length, random)) : it))
    const bias = positionBias(tried)
    if (bias < bestBias) {
      best = tried
      bestBias = bias
    }
  }

  result.items = randomOrder(best.length, random).map((from) => best[from])
  return result
}

/* ------------------------------------------------------------------ */
/* PART VI — 빈칸 번호와 정답은 본문 순서로 코드가 맞춘다               */
/* ------------------------------------------------------------------ */

/**
 * 본문의 빈칸 표시 `{31:단어}` 를 나오는 순서대로 읽어, 번호와 정답을 본문 자리에 맞춘다. 받은 결과를 고쳐 쓴다.
 *
 * 프롬프트는 본문 빈칸을 나오는 순서대로 31 … 35 로 쓰게 하는데 "넣을 단어" 는 1~5 번호의 목록으로 준다. 모델이 blanks 의 no 를
 * 목록 순서로 매기면 정답해설의 31번 정답이 본문 31번 자리의 말과 달라진다 — 번호만 봐서는 알 수 없는 어긋남이다.
 * 표시에 그 자리의 단어를 함께 받아(buildPartVIPrompt) 여기서 맞춘다.
 *
 * - 번호는 표시가 나오는 순서대로 startNo, startNo + 1 … 로 다시 매긴다. 본문은 화면 · 문서가 쓰는 `{31}` 꼴로 되돌린다.
 * - blanks 는 표시 속 단어와 answer 가 같은 것끼리(대소문자 무시) 짝지어 no 를 그 자리의 번호로 바꾸고, 번호 순으로 놓는다
 *   (id · clue 는 정답을 따라간다).
 * - 짝을 찾지 못한 표시(단어가 없거나 정답 목록에 없는 말)는 unmatched 에 남긴다 — 검사(checkVI)가 "본문 빈칸과 정답이 맞지 않음" 으로 짚는다.
 *   짝 없는 정답은 제 번호가 남은 자리의 번호면 그대로 두고, 아니면 남은 자리의 번호를 차례로 받는다 (번호가 겹치거나 비지 않게).
 *   그 자리가 맞는지는 알 수 없다.
 *
 * 빈칸 앞 관사(a(n))와 검사는 `{31}` 꼴을 보므로 이 뒤에 돌린다.
 *
 * @param {{story?: string, blanks?: Array<{no, answer}>}} result PART VI 결과
 * @param {{startNo?: number}} [payload] 재료 — 첫 빈칸의 번호
 */
export function alignPartVI(result, payload) {
  if (typeof result?.story !== 'string') return result
  const startNo = Number.isInteger(payload?.startNo) ? payload.startNo : 31
  const marks = []
  result.story = result.story.replace(/\{\s*\d+\s*(?::([^{}]*))?\}/g, (_, word) => {
    marks.push({ no: startNo + marks.length, word: String(word || '').trim() })
    return `{${marks[marks.length - 1].no}}`
  })

  const blanks = (Array.isArray(result.blanks) ? result.blanks : []).filter((b) => b && typeof b === 'object')
  const same = (a, b) => String(a || '').trim().toLowerCase() === String(b || '').trim().toLowerCase()
  const free = new Set(blanks)
  const unmatched = []
  for (const mark of marks) {
    const hit = mark.word ? [...free].find((b) => same(b.answer, mark.word)) : null
    if (!hit) {
      unmatched.push(mark)
      continue
    }
    hit.no = mark.no
    free.delete(hit)
  }

  const open = new Set(unmatched.map((m) => m.no))
  const adrift = []
  for (const b of free) {
    if (open.has(Number(b.no))) open.delete(Number(b.no))
    else adrift.push(b)
  }
  const spare = [...open]
  adrift.forEach((b, i) => {
    if (i < spare.length) b.no = spare[i]
  })

  if (Array.isArray(result.blanks)) result.blanks = blanks.sort((a, b) => Number(a.no) - Number(b.no))
  if (unmatched.length) result.unmatched = unmatched.map((m) => `${m.no}번 자리${m.word ? ` ${m.word}` : ''}`)
  else delete result.unmatched
  return result
}

/**
 * 저장된 AI 결과에 지금 규칙을 다시 입힌 사본 — PART III 힌트(두 글자)와 인정 정답, PART V · VI 빈칸 앞 a(n).
 * 규칙을 바꾸기 전에 만든 시험지도 문항을 다시 만들지 않고 내려받기만 하면 맞는다.
 * 받은 값은 건드리지 않는다. 몇 번을 입혀도 결과가 같다.
 */
export function withCurrentRules(gen) {
  if (!gen?.byPart) return gen
  const byPart = { ...gen.byPart }
  const three = byPart.III?.result
  if (Array.isArray(three?.items)) {
    const result = resolveHints({ ...three, items: three.items.map((it) => ({ ...it })) }, gen.payloads?.III)
    byPart.III = { ...byPart.III, result, issues: checkIII(result) }
  }
  const five = byPart.V?.result
  if (Array.isArray(five?.items)) {
    byPart.V = { ...byPart.V, result: { ...five, items: five.items.map((it) => ({ ...it, sentence: neutralArticles(it.sentence) })) } }
  }
  const six = byPart.VI?.result
  if (six?.story) byPart.VI = { ...byPart.VI, result: { ...six, story: neutralArticles(six.story) } }
  return { ...gen, byPart }
}

/* ------------------------------------------------------------------ */
/* 검사                                                                */
/* ------------------------------------------------------------------ */

/**
 * @param {{items: Array<{id, headword, synonyms?: string[], derivatives?: string[]}>}} payload 재료. 정답마다 단어장 유의어 · 파생어가 함께 온다
 */
function checkII(result, payload) {
  const issues = []
  const defs = result?.definitions || []
  if (defs.length !== payload.items.length) issues.push(`풀이가 ${defs.length}개 (${payload.items.length}개여야 함)`)

  for (const d of defs) {
    const n = countWords(d.definition)
    if (n < 8 || n > 24) issues.push(`${d.headword} — 풀이가 ${n}단어 (10~20 권장)`)
    const stem = String(d.headword || '').toLowerCase().slice(0, 5)
    if (stem && String(d.definition || '').toLowerCase().includes(stem)) {
      issues.push(`${d.headword} — 풀이에 표제어가 그대로 드러남`)
    }
  }

  const dw = result?.distractor?.word
  if (!dw) issues.push('distractor 가 없음')
  else if (defs.some((d) => inflectionKey(d.headword) === inflectionKey(dw))) {
    issues.push(`distractor(${dw}) 가 정답과 겹침`)
  } else {
    // 끼워 넣은 보기가 어느 정답의 단어장 유의어 · 파생어면, 학생이 단어장에서 그 정답과 같은 뜻 · 같은 어족으로 배운 말이다 —
    // 그 풀이에도 들어맞아 답이 둘이 된다. 굴절형까지 같은 말로 본다. 유의어 · 파생어를 넘기지 않던 예전 재료는 견줄 것이 없다
    const key = inflectionKey(dw)
    for (const it of payload.items) {
      for (const [list, kind] of [[it.synonyms, '유의어'], [it.derivatives, '파생어']]) {
        if ((list || []).some((w) => inflectionKey(w) === key)) issues.push(`distractor(${dw}) 가 정답 ${it.headword} 의 단어장 ${kind}`)
      }
    }
  }
  return issues
}

function checkIII(result) {
  const issues = []
  const items = result?.items || []
  if (items.length !== 5) issues.push(`문항이 ${items.length}개 (5개여야 함)`)

  const kinds = items.map((i) => i.kind)
  if (kinds.filter((k) => k === 'derivative').length !== 2) issues.push('파생어 문항이 2개가 아님')
  if (kinds.filter((k) => k === 'synonym').length !== 1) issues.push('유의어 문항이 1개가 아님')
  if (kinds.filter((k) => k === 'antonym').length !== 2) issues.push('반의어 문항이 2개가 아님')

  // 파생어 가드레일 — 보기와 정답의 끝이 같거나 같은 방식이면 베끼는 것만으로 풀리고, 두 문항이 같은 유형이어도 안 된다.
  // 생성할 때 걸리면 다시 만들므로(generateQuizParts), 여기 남은 것은 다시 만들어도 풀리지 않은 것이다
  issues.push(...derivativeGuard(items).map((g) => g.text))

  for (const it of items) {
    if (it.kind === 'derivative') {
      // 단순 -ly 파생은 양쪽 방향 모두 — 정답이 -ly 를 붙인 부사여도, 표제어(-ly 부사)에서 -ly 만 뗀 말이어도 관계를 몰라도 맞힌다
      if (/ly$/i.test(it.answer || '')) issues.push(`${it.headword} — 정답이 단순 -ly 파생(${it.answer})`)
      else if (lyOnly(it.headword, it.answer)) issues.push(`${it.headword} — 정답이 단순 -ly 파생(${it.answer} · 표제어에서 -ly 만 뗀 꼴)`)
      if (it.hint) issues.push(`${it.headword} — 파생어 문항에는 첫 글자를 주지 않는다`)
    } else if (!it.hint) {
      issues.push(`${it.headword} — 첫 글자 힌트가 없음`)
    } else if (!String(it.answer || '').toLowerCase().startsWith(String(it.hint).toLowerCase())) {
      issues.push(`${it.headword} — 힌트(${it.hint})가 정답(${it.answer})의 앞부분과 다름`)
    } else if (it.hint.length > HINT_MAX) {
      // 힌트는 두 글자까지 — 겹치는 말은 함께 정답으로 인정한다 (resolveHints)
      issues.push(`${it.headword} — 힌트가 ${it.hint}___ 로 ${it.hint.length}글자 드러남 (${HINT_MAX}글자까지)`)
    }
  }
  return issues
}

/**
 * @param {{items?: Array<{id, headword, synonyms: string[]}>}} [payload] 재료. 주면 오답이 그 표제어의 단어장 유의어인지 견준다
 */
function checkV(result, payload) {
  const issues = []
  const items = result?.items || []
  if (items.length !== 5) issues.push(`문항이 ${items.length}개 (5개여야 함)`)

  const material = new Map((payload?.items || []).map((p) => [String(p.id), p]))
  const counts = []
  items.forEach((it, index) => {
    const n = countWords(it.sentence)
    if (n < 20 || n > 45) issues.push(`${n}단어 문장 (25~40 권장)`)
    const blanks = (String(it.sentence || '').match(/_{5,}/g) || []).length
    if (blanks !== 1) issues.push(`빈칸이 ${blanks}개인 문장이 있음`)
    if ((it.choices || []).length !== 5) issues.push(`선택지가 ${(it.choices || []).length}개인 문항이 있음`)
    const answers = it.answers || []
    if (!answers.length) issues.push('정답이 없는 문항이 있음')
    if (answers.some((n2) => n2 < 1 || n2 > 5)) issues.push('정답 번호가 1~5 범위를 벗어남')
    if ((it.clues || []).length < 2) issues.push(`문맥 단서가 ${(it.clues || []).length}개 (2개 이상 필요)`)
    counts.push(answers.length)

    // 선택지는 고3(수능) 수준까지 — 수능 범위를 넘는 드문 말로 짚어 둔 오답이 다시 나왔는지
    const wrong = (it.choices || []).filter((_, k) => !answers.includes(k + 1))
    const rare = wrong.filter(isBeyondExamDistractor)
    if (rare.length) issues.push(`오답 ${rare.join(', ')} — 수능 범위를 넘는 드문 말`)

    if (answers.length > 3) issues.push(`정답이 ${answers.length}개인 문항이 있음 (1~3개)`)

    const no = `${26 + index}번`

    // 선지 자리는 코드가 다시 놓는다(arrangePartV). 정답 번호를 읽을 수 없는 문항은 섞지 못해 AI 가 낸 자리 그대로다
    if (!canReorder(it)) issues.push(`${no} — 선지를 섞지 못함 (정답 번호가 숫자가 아니거나 선지 밖) — AI 가 낸 자리 그대로`)

    // 단어장은 나눠 준 뒤 고칠 수 없다 — 그 표제어의 단어장 유의어를 오답으로 쓰면 시험이 단어장과 부딪힌다.
    // 굴절형까지 같은 말로 본다. 재료가 없거나 유의어 칸이 빈 표제어는 견줄 것이 없다
    const source = material.get(String(it.id))
    const taught = new Set((source?.synonyms || []).map((w) => inflectionKey(w)).filter(Boolean))
    const clash = wrong.filter((w) => taught.has(inflectionKey(w)))
    if (clash.length) issues.push(`${no} — 오답 ${clash.join(', ')} 은(는) ${source.headword} 의 단어장 유의어 (단어장과 부딪힘)`)

    /*
     * 오답이 모두 반대 방향이면 쉬운 반대말을 지우고 남은 것을 다 고르면 풀린다(시험지 검수 06-30 · 07-26).
     * 버리는 오답(반대 방향 쉬운 말) 1개 이상, 근접 오답(같은 방향 · 비슷한 형태) 정확히 1개.
     *
     * 정답이 1개인 문항은 오답이 넷이라, 근접이 1개면 버림이 3개다 — 버림을 다 지우면 남은 둘에서 고르는 2지선다가 된다.
     * 그런 문항은 버림을 많아야 2개로 하고 나머지를 근접 오답으로 채운다.
     */
    const roles = Array.isArray(it.roles) ? it.roles : []
    if (roles.length !== 5) {
      issues.push(`${no} — 선택지 표시(roles)가 없음`)
    } else {
      if (roles.some((r, k) => (r === '정답') !== answers.includes(k + 1))) {
        issues.push(`${no} — 정답 번호와 선택지 표시(roles)가 어긋남`)
      }
      if (roles.some((r) => !CHOICE_ROLES.includes(r))) issues.push(`${no} — 모르는 선택지 표시(${roles.join('·')})`)
      if (!roles.includes('버림')) issues.push(`${no} — 버리는 오답이 없음`)
      const near = roles.filter((r) => r === '근접').length
      const dropped = roles.filter((r) => r === '버림').length
      if (answers.length === 1) {
        if (dropped > 2) issues.push(`${no} — 정답이 1개인데 버리는 오답이 ${dropped}개 (많아야 2개 — 지우면 2지선다)`)
      } else if (near !== 1) issues.push(`${no} — 근접 오답이 ${near}개 (1개여야 함)`)
    }

    // 정답해설에 오답마다 틀린 이유를 한 마디씩 싣는다
    const reasons = Array.isArray(it.reasons) ? it.reasons : []
    const missing = (it.choices || []).filter((_, k) => !answers.includes(k + 1) && !String(reasons[k] || '').trim())
    if (missing.length) issues.push(`${no} — 틀린 이유가 없는 오답: ${missing.join(', ')}`)

    // 출제 뒤 정답 없이 다시 풀어 본 결과 — 오답을 답으로 고르거나 애매하다고 했으면 다른 정답으로 읽힐 여지가 있다
    issues.push(...answerCheckIssues(it, no))
  })

  if (counts.length && new Set(counts).size < 2) {
    issues.push(`정답 개수가 ${counts.join('·')} 로 흩어지지 않음 (1~3개로 섞여야 함)`)
  }
  // 고난도는 5문항 가운데 1~2문항 (20~30%)
  const hard = items.filter((it) => it.hard === true).length
  if (items.length && (hard < 1 || hard > 2)) issues.push(`고난도 문항이 ${hard}개 (1~2개)`)
  return issues
}

function checkVI(result, payload) {
  const issues = []
  const story = String(result?.story || '')
  const n = countWords(story.replace(/\{\d+\}/g, 'x'))
  if (n < 80 || n > 125) issues.push(`본문이 ${n}단어 (90~110 권장)`)

  const marks = story.match(/\{(\d+)\}/g) || []
  if (marks.length !== payload.items.length) issues.push(`본문의 빈칸 표시가 ${marks.length}개`)

  const blanks = result?.blanks || []
  if (blanks.length !== payload.items.length) issues.push(`정답이 ${blanks.length}개`)

  // 본문 표시 속 단어와 정답을 짝짓지 못한 자리 (alignPartVI 가 남긴다) — 그 번호의 정답이 본문의 그 자리 말과 다를 수 있다
  if (result?.unmatched?.length) issues.push(`본문 빈칸과 정답이 맞지 않음 (${result.unmatched.join(' · ')})`)

  issues.push(...storyPatternIssues(story))

  // 최근 시험지 이야기에 나온 이름을 다시 썼는지 (같은 이름이 주마다 되풀이됐다). 넘긴 이름이 없으면 볼 것이 없다
  const reused = storyNames(story).filter((name) => (payload.names || []).includes(name))
  if (reused.length) issues.push(`최근 시험지 이야기에 나온 이름을 다시 씀 (${reused.join(', ')})`)

  // 빈칸이 한곳에 몰리지 않아야 한다
  const positions = marks.map((m) => story.indexOf(m))
  for (let i = 1; i < positions.length; i += 1) {
    if (positions[i] - positions[i - 1] < 40) {
      issues.push('빈칸이 서로 너무 가까움')
      break
    }
  }
  return issues
}

/** PART I 점검은 응답이 빠지지 않았는지만 센다. 걸린 문항은 partOneNotes 가 화면 · 정답해설에 싣는다 */
function checkI(result, payload) {
  const got = new Set((result?.items || []).map((c) => String(c.id)))
  const missing = payload.items.filter((it) => !got.has(String(it.id)))
  return missing.length ? [`점검 결과에 ${missing.map((it) => `${it.no}번`).join(' · ')} 이(가) 없음`] : []
}

/**
 * PART IV 형태 근거 — 문항마다 형태 이름과 근거가 있는지, 형태 이름이 정답 글자와 맞는지.
 * 정답은 지문에 나온 그대로라 코드가 안다. AI 의 설명이 그 정답과 어긋나면(depletes 를 "과거형" 이라 함) 해설이 틀린 것이다.
 */
function checkIV(result, payload) {
  const issues = []
  const byId = new Map((result?.items || []).map((c) => [String(c.id), c]))
  for (const it of payload.items) {
    const c = byId.get(String(it.id))
    if (!c || !String(c.form || '').trim()) {
      issues.push(`${it.no}번 ${it.answer} — 형태 근거가 없음`)
      continue
    }
    const form = String(c.form).trim()
    if (!VERB_FORM_NAMES.includes(form)) issues.push(`${it.no}번 ${it.answer} — 모르는 형태 이름(${form})`)
    else if (!formNameFits(verbForm(it.answer, it.base), form)) issues.push(`${it.no}번 ${it.answer} — 형태를 "${form}" 이라 했는데 정답 글자와 맞지 않음`)
    if (!String(c.basis || '').trim()) issues.push(`${it.no}번 ${it.answer} — 왜 그 형태인지(근거)가 비었음`)
  }
  return issues
}

const CHECK = { I: checkI, II: checkII, III: checkIII, IV: checkIV, V: checkV, VI: checkVI }

/** 코드가 채운 말(낱말 수가 같은 단어장 유의어)에 붙이는 이유 — 화면에서 그 말 옆에 보인다 */
const RIVAL_WHY = '단어장 유의어 · 낱말 수가 같음'

/**
 * PART I 에서 정답 말고도 학생이 쓸 만한 말이 있는 문항 (PART I 점검 결과 + 지금 문항).
 * - likely: 정답보다 흔하거나 쉬워 학생이 먼저 쓸 말이 있다 → 뜻을 좁히기를 권한다 (Week 03 7번 "다르게" → differently)
 * - 아니면 들어맞기는 하는 말이다 → 채점 기준을 정해 둔다 (Week 03 5번 "정서적인" → emotional)
 * 뜻을 바꿔도 점검 결과는 바꾸기 전 뜻에 대한 것이므로 applied 로 따로 알린다.
 *
 * **단어장 유의어가 낱말 수까지 들어맞는 어구 문항은 점검 결과와 상관없이 싣는다** (q.rivals — buildPartI).
 * 정답이 여러 낱말 어구이고 단어장 유의어 가운데 낱말 수가 같은 말이 있으면, 학생이 그 말을 써도 틀렸다고 하기 어렵다.
 * AI 점검은 이런 말을 빠뜨릴 때가 있어 코드가 채운다 — 점검이 없거나 실패한 시험지에도 실린다.
 * 점검이 같은 말을 이미 올렸으면 한 번만 싣는다. 말마다 checked(점검이 올린 말인지)를 적어 둔다 — 좁힌 뜻은 점검이 올린 말을 보고 좁힌 것이다.
 *
 * @param {object} result PART I 점검 결과 { items: [{ id, others: [{word, likely, why}], prompt }] }
 * @param {Array} partI buildPartI 결과 (바꾼 뜻이 들어간 것)
 * @param {object} meanings 사람이 바꾼 뜻 { [rowId]: text }
 */
export function partOneNotes(result, partI, meanings = {}) {
  const byId = new Map((result?.items || []).map((c) => [String(c.id), c]))
  const notes = []
  for (const q of partI || []) {
    const c = byId.get(String(q.rowId))
    const answerKey = inflectionKey(q.answer)
    const others = (Array.isArray(c?.others) ? c.others : [])
      .filter((o) => o && String(o.word || '').trim() && inflectionKey(o.word) !== answerKey)
      .map((o) => ({ word: String(o.word).trim(), likely: o.likely === true, why: String(o.why || ''), checked: true }))
    for (const word of q.rivals || []) {
      const key = inflectionKey(word)
      if (!key || key === answerKey || others.some((o) => inflectionKey(o.word) === key)) continue
      others.push({ word, likely: false, why: RIVAL_WHY, checked: false })
    }
    if (!others.length) continue
    notes.push({
      no: q.no,
      rowId: q.rowId,
      answer: q.answer,
      meaning: q.meaning,
      others,
      likely: others.some((o) => o.likely),
      suggestion: String(c?.prompt || '').replace(/\s*\(\d+\)\s*$/, '').trim(),
      applied: Boolean(meanings?.[q.rowId]),
    })
  }
  return notes
}

/**
 * 다른 문항의 정답이 문항 글에 드러나는지 (Week 03 검수: PART IV 23 · 24 · 25번에 PART I 정답 value proposition ·
 * niche · concept creep 이 그대로 나왔다). 학생이 써야 하는 정답만 본다.
 *   - PART I 정답, PART III 정답(인정하는 말 모두) — 굴절형까지
 *   - PART IV 정답 형태(원형과 다를 때) — 그 형태 그대로. 원형은 보기에 이미 있다
 * 보는 글: PART IV 문항(앞뒤로 붙인 문장 포함) · PART V 문장 · PART VI 글.
 * 앞뒤 문장은 화면에서 사람이 붙이므로 그때마다 다시 본다.
 *
 * @returns {Array<{ where: string, rowId?: string, text: string }>}
 */
export function answerExposures({ partI = [], partIV = { items: [] }, partIVTexts = [], gen } = {}) {
  const texts = [
    ...partIV.items.map((it, i) => ({ where: `PART IV ${it.no}번`, rowId: it.rowId, text: partIVTexts[i] || '' })),
    ...(gen?.byPart?.V?.result?.items || []).map((it, i) => ({ where: `PART V ${26 + i}번`, text: it.sentence || '' })),
    ...(gen?.byPart?.VI?.result?.story
      ? [{ where: 'PART VI', text: String(gen.byPart.VI.result.story).replace(/\{\d+\}/g, '___') }]
      : []),
  ]
  const answers = [
    ...partI.map((q) => ({ label: `PART I ${q.no}번 정답`, words: [q.answer], inflected: true })),
    ...(gen?.byPart?.III?.result?.items || []).map((it, i) => ({
      label: `PART III ${16 + i}번 정답`,
      words: partThreeAnswers(it),
      inflected: true,
    })),
    ...partIV.items
      .filter((it) => it.answer && String(it.answer).toLowerCase() !== String(it.base).toLowerCase())
      .map((it) => ({ label: `PART IV ${it.no}번 정답`, words: [it.answer], inflected: false })),
  ]

  const out = []
  for (const t of texts) {
    for (const a of answers) {
      for (const w of a.words) {
        const found = a.inflected ? findInflected(w, t.text) : findWholeWord(t.text, w)
        if (!found) continue
        out.push({ where: t.where, rowId: t.rowId, text: `${t.where} 글에 ${a.label} ${w} 이(가) 드러남${found.toLowerCase() === w.toLowerCase() ? '' : ` (${found})`}` })
        break
      }
    }
  }
  return out
}

/**
 * PART V 복수 정답 점검 결과(it.answerCheck)를 정답과 견준다.
 * - 오답을 fits 로 골랐다 → 다른 정답으로 읽힌다
 * - 오답을 doubtful 로 짚었다 → 답으로 읽힐 여지가 있다
 * - 정답을 fits 에서 뺐다 → 정답이 문맥에 약하다
 */
export function answerCheckIssues(it, no) {
  const check = it.answerCheck
  if (!check) return []
  if (check.error) return [`${no} — 복수 정답 점검 실패 (${check.error})`]
  const answers = it.answers || []
  const choice = (n) => `${'①②③④⑤'[n - 1] || n} ${(it.choices || [])[n - 1] ?? ''}`
  const out = []
  for (const n of check.fits || []) {
    if (!answers.includes(n)) out.push(`${no} — ${choice(n)} 도 답으로 읽힘 (다시 풀어 본 결과)`)
  }
  for (const d of check.doubtful || []) {
    if (!answers.includes(d.choice)) out.push(`${no} — ${choice(d.choice)} 가 답으로 읽힐 여지: ${d.why || ''}`)
  }
  for (const n of answers) {
    if ((check.fits || []).includes(n)) continue
    // 정답을 애매하다고 했으면 그 이유를 붙인다 — 정답이 문맥에 약하다는 뜻이다
    const doubt = (check.doubtful || []).find((d) => d.choice === n)
    out.push(`${no} — 정답 ${choice(n)} 를 다시 풀 때 ${doubt ? `확신하지 못함: ${doubt.why}` : '고르지 않음'}`)
  }
  return out
}

/** 받은 PART 하나를 검사한다 — 점검 도구와 스모크 테스트가 쓴다 */
export const checkPart = (part, result, payload) => CHECK[part](result, payload)

/** PART 를 넘나드는 중복. 한 PART 안에서는 배정 단계에서 이미 막았다. */
function crossCheck(byPart) {
  const issues = []
  const seen = new Map()

  const note = (word, where) => {
    const key = inflectionKey(word)
    if (!key) return
    if (seen.has(key) && seen.get(key) !== where) {
      issues.push(`${word} — ${seen.get(key)} 와 ${where} 에 겹쳐 나옴`)
    } else {
      seen.set(key, where)
    }
  }

  const dw = byPart.II?.result?.distractor?.word
  if (dw) note(dw, 'PART II distractor')
  for (const it of byPart.III?.result?.items || []) for (const a of partThreeAnswers(it)) note(a, 'PART III 정답')
  for (const it of byPart.V?.result?.items || []) {
    for (const n of it.answers || []) note((it.choices || [])[n - 1], 'PART V 정답')
  }
  for (const b of byPart.VI?.result?.blanks || []) note(b.answer, 'PART VI 정답')

  return issues
}

/**
 * 다른 문항의 정답이 PART V 선지 · PART II 보기에 **그 꼴 그대로, 또는 파생형으로** 나오는 곳.
 *
 * 한 시험에서 같은 어족은 한 번만 낸다. 표제어끼리는 배정이 미루지만(quizAllocate), AI 가 만든 말은 배정이 알 수 없다 —
 * PART III 의 정답(표제어의 반의어)과 PART V 의 선지가 같은 어족이면, 한쪽이 다른 쪽의 답을 비춘다.
 *
 * - 보는 정답: PART I · II · VI 의 표제어, PART III 의 인정하는 정답 모두, PART IV 의 정답 형태, PART V 의 정답 선지
 * - 보는 자리: PART V 의 선지 다섯(오답 포함), PART II 의 보기 여섯(끼워 넣은 보기 포함). 그 문항 자신의 정답과는 견주지 않는다
 * - 같은 어족인지는 글자로 본다(sameFamily). 표제어 정답은 단어장의 파생어 칸도 본다 — 어간이 바뀌는 파생형은 글자로 못 가른다
 * - **PART IV 문장은 보지 않는다.** 지문에서 가져온 문장이라 다른 문항의 정답이 들어 있을 수 있다 (허용)
 * - 정답끼리 꼴까지 같은 것은 crossCheck 가 이미 짚으므로 여기서는 빼고, 그 밖의 겹침만 싣는다
 *
 * @param {{parts: object, payloads: object, byPart: object}} quiz 배정 · 재료 · 받은 결과
 * @returns {string[]} 사람이 읽을 문장
 */
export function familyLeaks({ parts, payloads, byPart }) {
  // 표제어 → 단어장의 파생어. 배정된 줄에서만 모은다
  const derivedOf = new Map()
  for (const [key, list] of Object.entries(parts || {})) {
    for (const row of (key === 'III' ? list.all : list) || []) derivedOf.set(inflectionKey(row.headword), words(row.derivatives))
  }

  const answers = []
  const answer = (part, owner, label, word) => {
    if (String(word || '').trim()) answers.push({ part, owner, label, word: String(word).trim(), derived: derivedOf.get(inflectionKey(word)) || [] })
  }
  for (const q of payloads?.I?.items || []) answer('I', `I:${q.id}`, `PART I ${q.no}번 정답`, q.answer)
  ;(parts?.II || []).forEach((row, i) => answer('II', `II:${i}`, `PART II ${11 + i}번 정답`, row.headword))
  ;(byPart?.III?.result?.items || []).forEach((it, i) => {
    for (const a of partThreeAnswers(it)) answer('III', `III:${i}`, `PART III ${16 + i}번 정답`, a)
  })
  for (const q of payloads?.IV?.items || []) answer('IV', `IV:${q.id}`, `PART IV ${q.no}번 정답`, q.answer)
  const five = byPart?.V?.result?.items || []
  five.forEach((it, i) => {
    for (const n of it.answers || []) answer('V', `V:${i}`, `PART V ${26 + i}번 정답`, (it.choices || [])[n - 1])
  })
  for (const b of byPart?.VI?.result?.blanks || []) answer('VI', `VI:${b.no}`, `PART VI ${b.no}번 정답`, b.answer)

  // 보는 자리. isAnswer — 그 말이 그 문항의 정답이기도 한가 (PART V 의 정답 선지 · PART II 의 제 보기)
  const places = []
  five.forEach((it, i) => {
    ;(it.choices || []).forEach((word, k) => places.push({ owner: `V:${i}`, label: `PART V ${26 + i}번 선지`, word, isAnswer: (it.answers || []).includes(k + 1) }))
  })
  ;(parts?.II || []).forEach((row, i) => places.push({ owner: `II:${i}`, label: 'PART II 보기', word: row.headword, isAnswer: true }))
  const extra = byPart?.II?.result?.distractor?.word
  if (extra) places.push({ owner: 'II:distractor', label: 'PART II 보기', word: extra, isAnswer: false, distractor: true })

  // crossCheck 가 꼴이 같은 것을 짚는 범위 — PART II 의 끼워 넣은 보기, PART III · V · VI 의 정답
  const CROSS = new Set(['III', 'V', 'VI'])
  const out = []
  const told = new Set()
  for (const p of places) {
    const key = inflectionKey(p.word)
    if (!key) continue
    // 그 자리의 말이 표제어면 그 파생어 칸도 본다 (PART II 의 보기)
    const derivedHere = derivedOf.get(key) || []
    for (const a of answers) {
      if (a.owner === p.owner) continue
      const answerKey = inflectionKey(a.word)
      const same = key === answerKey
      const listed = a.derived.some((d) => inflectionKey(d) === key) || derivedHere.some((d) => inflectionKey(d) === answerKey)
      if (!same && !listed && !sameFamily(p.word, a.word)) continue
      if (same && CROSS.has(a.part) && ((p.owner.startsWith('V:') && p.isAnswer) || p.distractor)) continue
      // 같은 쌍을 양쪽에서 두 번 싣지 않는다 (PART II 의 두 보기가 서로의 정답이다)
      const pair = [`${p.owner}|${key}`, `${a.owner}|${inflectionKey(a.word)}`].sort().join(' ~ ')
      if (told.has(pair)) continue
      told.add(pair)
      out.push(`${p.label} ${p.word} — ${a.label} ${a.word} ${same ? '그대로' : '와 같은 어족(파생형)'}`)
    }
  }
  return out
}

/**
 * 만든 PART V 를 정답을 알려 주지 않고 AI 에게 다시 풀게 해, 문항마다 answerCheck 를 붙인다.
 * 점검이 실패해도 문항은 살린다 — 실패한 사실을 answerCheck.error 로 남겨 검사에 짚는다.
 */
export async function checkPartVAnswers(result, { model, effort }) {
  const items = (result?.items || []).filter((it) => Array.isArray(it.choices) && it.choices.length)
  if (!items.length) return result
  try {
    const { result: checked } = await post({
      part: 'VCHECK',
      payload: { items: items.map((it, i) => ({ id: String(it.id ?? i), sentence: it.sentence, choices: it.choices })) },
      model,
      effort,
    })
    const byId = new Map((checked?.items || []).map((c) => [String(c.id), c]))
    items.forEach((it, i) => {
      const c = byId.get(String(it.id ?? i))
      it.answerCheck = c
        ? {
            fits: (c.fits || []).map(Number).filter((n) => n >= 1 && n <= 5),
            doubtful: (c.doubtful || []).filter((d) => d && Number(d.choice) >= 1).map((d) => ({ choice: Number(d.choice), why: String(d.why || '') })),
          }
        : { error: '점검 결과에 이 문항이 없음' }
    })
  } catch (err) {
    for (const it of items) it.answerCheck = { error: err.message }
  }
  return result
}

/* ------------------------------------------------------------------ */
/* 실행                                                                */
/* ------------------------------------------------------------------ */

/** PART III 가 파생어 가드레일에 걸렸을 때 다시 만드는 횟수 */
export const GUARD_RETRIES = 2

/**
 * 받은 PART III 를 파생어 가드레일(derivativeGuard)에 대 보고, 걸리면 걸린 내용을 프롬프트에 붙여 다시 만든다.
 *
 * 프롬프트의 "보기와 정답의 어미가 달라야 한다" 는 부탁이라 어길 수 있다. 예전에는 노란 줄로 알리기만 해서
 * 사람이 못 보면 그대로 인쇄됐다. 걸린 채로 두지 않고 GUARD_RETRIES 번까지 다시 만들어, 가장 덜 걸린 것을 쓴다.
 * - 다시 만들어도 풀리지 않는 것(두 표제어의 후보가 같은 방식뿐)만 남으면 다시 만들지 않는다 — 배정에서 막는다.
 * - 다시 만들다 실패하면(네트워크 · 시간 초과) 그때까지 가장 나은 것을 쓴다. 남은 것은 검사(checkIII)가 짚는다.
 * 힌트(resolveHints)는 여기서 입힌다 — 고른 결과에만 입히면 된다.
 *
 * @returns {{ result, usage, durationMs, guardRetries: number }}
 */
export async function guardPartIII(first, payload, { model, effort, signal } = {}) {
  let best = { ...first, guard: derivativeGuard(first.result?.items, payload) }
  let guardRetries = 0
  while (guardRetries < GUARD_RETRIES && best.guard.some((g) => g.fixable) && !signal?.aborted) {
    guardRetries += 1
    let again
    try {
      again = await post({ part: 'III', payload: { ...payload, retry: best.guard.filter((g) => g.fixable).map((g) => g.text) }, model, effort })
    } catch {
      break
    }
    const guard = derivativeGuard(again.result?.items, payload)
    if (guard.length < best.guard.length) best = { ...again, guard }
  }
  resolveHints(best.result, payload)
  return { result: best.result, usage: best.usage, durationMs: best.durationMs, guardRetries }
}

/**
 * 네 PART 를 동시에 만든다.
 * 하나가 실패해도 나머지는 살린다 — 다시 만들 때 성공한 것까지 버릴 이유가 없다.
 *
 * only 를 주면 그 PART 만 다시 만들고 나머지는 previous(지난 결과) 그대로 둔다.
 * 검사에 걸린 PART 하나 때문에 멀쩡한 셋까지 버리지 않게 한다.
 *
 * avoidNames — 최근 시험지 이야기에 나온 이름 (recentStoryNames). PART VI 프롬프트에 "쓰지 말 이름" 으로 실린다.
 */
export async function generateQuizParts({ parts, model, effort, startNo = 31, onProgress, signal, only, previous, meanings, avoidNames }) {
  const targets = only?.length ? QUIZ_PARTS.filter((p) => only.includes(p)) : QUIZ_PARTS
  const fresh = buildPayloads(parts, startNo, meanings, { avoidNames: avoidNames || [] })
  // 다시 만들지 않는 PART 는 지난 재료를 그대로 둔다 (VI 의 도입 · 마무리 틀도)
  const payloads = previous?.payloads
    ? Object.fromEntries(QUIZ_PARTS.map((p) => [p, targets.includes(p) ? fresh[p] : previous.payloads[p] || fresh[p]]))
    : fresh
  const byPart = previous && only?.length ? { ...previous.byPart } : {}
  let done = 0

  const report = () => onProgress?.({ done, total: targets.length })
  report()

  await Promise.all(
    targets.map(async (part) => {
      if (signal?.aborted) return
      try {
        const first = await post({ part, payload: payloads[part], model, effort })
        // PART III 파생어 문항은 가드레일에 걸리면 걸린 내용을 알려 다시 만든다
        const { result, usage, durationMs, guardRetries } =
          part === 'III' ? await guardPartIII(first, payloads.III, { model, effort, signal }) : first
        // 빈칸 바로 앞 관사는 a(n) — "a ___" 는 첫소리가 다른 보기를 지운다 (Week 03 검수 35번)
        if (part === 'V') for (const it of result?.items || []) it.sentence = neutralArticles(it.sentence)
        // PART VI 는 그보다 먼저 본문 표시({31:단어})로 번호와 정답을 본문 자리에 맞추고, 본문을 {31} 꼴로 되돌린다
        if (part === 'VI' && result) result.story = neutralArticles(alignPartVI(result, payloads.VI).story)
        // PART V 의 선지 자리와 문항 순서는 코드가 다시 놓는다 — AI 는 매주 같은 자리에 정답을 둔다.
        // 점검과 검사가 선지 번호로 말하므로 그보다 먼저 한다. 섞기 전에 이유 · 표시의 칸 수를 선지에 맞춘다
        if (part === 'V') arrangePartV(alignPartV(result))
        // PART V 는 만든 뒤 정답 없이 한 번 더 풀어 복수 정답을 점검한다 (시험지 검수 기준)
        if (part === 'V') await checkPartVAnswers(result, { model, effort })
        byPart[part] = {
          result,
          usage,
          durationMs,
          issues: CHECK[part](result, payloads[part]),
          // 가드레일에 걸려 다시 만든 횟수 (PART III)
          ...(guardRetries ? { guardRetries } : {}),
        }
      } catch (err) {
        byPart[part] = { error: err.message, issues: [] }
      } finally {
        done += 1
        report()
      }
    })
  )

  // PART VI 보기는 정답 순서와 어긋나게 섞는다
  const viBlanks = byPart.VI?.result?.blanks || []
  const viChoices = shuffleChoices(viBlanks.map((b) => b.answer))

  return {
    byPart,
    payloads,
    choices: { VI: viChoices },
    // PART 를 넘나드는 겹침 — 정답끼리 같은 것, 그리고 다른 문항의 정답이 PART V 선지 · PART II 보기에 같은 어족으로 나온 것
    crossIssues: [...crossCheck(byPart), ...familyLeaks({ parts, payloads, byPart })],
    failed: QUIZ_PARTS.filter((p) => byPart[p]?.error),
  }
}
