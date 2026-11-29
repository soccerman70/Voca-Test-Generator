/**
 * 시험지 6개 PART 에 표제어를 나눠 담는다.
 *
 * 두 가지 원칙만 지킨다.
 *   1. 조건이 까다로운 PART 가 먼저 가져간다 (IV → III → II → V → VI → I)
 *      늦게 배정되는 PART 일수록 아무 낱말이나 받아도 되기 때문이다.
 *   2. 한 번 쓴 말은 다시 쓰지 않는다. 비교는 굴절형 기준이라
 *      develop 을 쓴 뒤 developing 이 다른 PART 로 새어 나가지 않는다.
 *
 * AI 를 부르지 않는다. 여기서 나온 숫자를 보고 각 PART 가 성립하는지 먼저 판단한다.
 */

import { inflectionKey, findInflected, findWholeWord } from './duplicates.js'
import { isPhrase } from './tokenize.js'
import { hasQuestionBlank } from './passages.js'
import { answerKinds, forcedSameKind, isHyphenCompound, onlyLyAdverbs, rivalSynonyms, wordFamilies } from './quizRules.js'

/**
 * 그 표제어가 문장에 나오는지 — 굴절형까지(niche · niches), 불규칙형은 지문 형태(surface)로.
 * PART IV 문장은 지문 원문 그대로 시험지에 실리므로, 거기 나오는 말을 학생이 써야 하는 정답으로 내면 답이 드러난다.
 */
export function mentions(sentence, row) {
  const text = String(sentence || '')
  if (!text) return false
  return Boolean(findInflected(row.headword, text) || (row.surface && findWholeWord(text, row.surface)))
}

/** 배정 순서대로. need 는 그 PART 가 필요로 하는 표제어 수. */
export const PARTS = [
  { key: 'IV', need: 5, label: '동사 형태 변형', why: '동사만 쓸 수 있고 형태까지 달라야 한다' },
  { key: 'III', need: 5, label: '어휘 관계 분석', why: '파생어·유의어·반의어를 가진 말이어야 한다' },
  { key: 'II', need: 5, label: '영영풀이 매칭', why: '품사를 형용사·부사로 통일해야 한다' },
  { key: 'V', need: 5, label: '복수 정답 유의어 변별', why: '유의어가 2개 있어야 한다' },
  { key: 'VI', need: 5, label: '지문형 빈칸 서사', why: '원형 그대로 넣으므로 어구는 쓰지 않는다' },
  { key: 'I', need: 10, label: '우리말 → 영어 쓰기', why: '어구를 우선 쓰고 남은 말로 채운다' },
]

/**
 * 지문에 나온 형태를 갈래로 나눈다. 구동사는 첫 낱말이 변하므로 그것만 본다.
 * 동명사와 현재분사, 과거와 과거분사는 문맥을 봐야 갈리므로 여기서 나누지 않는다 — AI 가 판정한다.
 */
export function verbForm(surface, headword) {
  const head = (t) => String(t || '').toLowerCase().trim().split(/\s+/)[0] || ''
  const s = head(surface)
  const h = head(headword)
  if (!s || !h) return 'base'
  if (s === h) return 'base'
  if (s === `${h}s` || s === `${h}es` || (h.endsWith('y') && s === `${h.slice(0, -1)}ies`)) return 'third'
  if (s.endsWith('ing')) return 'ing'
  if (s.endsWith('ed')) return 'ed'
  return 'irregular'
}

export const FORM_LABEL = {
  base: '원형',
  third: '3인칭 단수',
  ing: '-ing (동명사·현재분사)',
  ed: '-ed (과거·과거분사)',
  irregular: '불규칙 변화',
}

/**
 * 형태가 겹치지 않게 동사를 고른다.
 * 형태별로 한 개씩 돌아가며 담아, 후보가 넉넉하면 5문항이 모두 다른 형태가 된다.
 * 형태 가짓수가 모자라면 두 바퀴째부터 같은 형태가 섞인다 (명세가 허용하는 범위).
 *
 * 같은 표제어가 서로 다른 형태로 두 번 나올 수 있다(developed / developing).
 * 형태만 보고 뽑으면 둘 다 담기므로, 뽑는 순간에도 대장을 확인한다.
 *
 * 한 문장에서 동사를 둘 고르면 한 문항의 문장이 다른 문항의 정답 형태를 그대로 보여준다.
 * 이미 뽑은 문항의 문장에 이 동사의 지문 형태가 있거나, 이 동사의 문장에 이미 뽑은 정답 형태가 있으면 건너뛴다.
 *
 * @param {object} [options]
 * @param {(row) => boolean} [options.allowed] 뽑아도 되는 줄인지 (지문 상한). 안 되는 줄은 건너뛴다
 * @param {(row) => void} [options.onPick] 뽑을 때마다 부른다 (지문별 수를 센다)
 * @param {Array} [options.picked] 앞서 뽑아 둔 것. 주면 거기에 이어 담는다 — 상한을 풀고 모자란 만큼 더 뽑을 때
 * @param {(row) => string} [options.apartBy] 뽑는 줄끼리 이 값(지문 이름)이 겹치면 안 될 때. 주면 형태마다 하나씩 고르기 전에
 *   형태와 지문을 먼저 짝짓는다 — 앞에서부터 집으면 한 형태의 동사가 이미 쓴 지문에만 남아 그 형태를 잃는다.
 *   겹치지 않게 하는 일 자체는 allowed 가 맡는다 (부르는 쪽이 이미 뽑은 줄과 견준다).
 */
function takeDiverseVerbs(candidates, need, ledger, { allowed = () => true, onPick = () => {}, picked = [], apartBy = null } = {}) {
  const showsForm = (sentence, row) => Boolean(row.surface && findWholeWord(String(sentence || ''), row.surface))
  const clashes = (row, others) => others.some((p) => showsForm(p.sentence, row) || showsForm(row.sentence, p))
  const byForm = new Map()
  for (const row of candidates) {
    const form = verbForm(row.surface, row.headword)
    if (!byForm.has(form)) byForm.set(form, [])
    byForm.get(form).push(row)
  }

  if (apartBy) {
    // 아직 없는 형태마다 서로 다른 지문의 동사를 하나씩 — 가장 많은 형태가 살도록 짝을 맞춘다 (이분 매칭).
    // 후보 순서(섞은 순서)의 앞쪽부터 맞춰 보므로 시험지마다 달라진다. 어느 지문인지 모르는 줄은 저마다 다른 지문으로 친다
    const usable = (row) => Boolean(inflectionKey(row.headword)) && !ledger.has(inflectionKey(row.headword)) && allowed(row) && !clashes(row, picked)
    const have = new Set(picked.map((p) => verbForm(p.surface, p.headword)))
    const formAt = new Map() // 지문 → 그 지문을 쓰는 형태
    const rowFor = new Map() // 형태 → 고른 줄
    const assign = (form, tried) => {
      for (const row of byForm.get(form)) {
        if (!usable(row)) continue
        const at = apartBy(row) || row
        if (tried.has(at)) continue
        tried.add(at)
        if (!formAt.has(at) || assign(formAt.get(at), tried)) {
          formAt.set(at, form)
          rowFor.set(form, row)
          return true
        }
      }
      return false
    }
    for (const form of byForm.keys()) if (!have.has(form)) assign(form, new Set())
    for (const row of rowFor.values()) {
      // 짝을 맞춘 뒤 다시 본다 — 서로의 문장에 정답 형태가 드러나거나 어족이 겹치는 둘이 함께 짝지어졌을 수 있다
      if (picked.length >= need || !usable(row)) continue
      ledger.add(inflectionKey(row.headword))
      onPick(row)
      picked.push(row)
    }
  }

  // 한 바퀴에 형태마다 하나씩. 앞서 뽑아 둔 것이 있으면 첫 바퀴에서는 이미 있는 형태를 건너뛴다 — 없는 형태부터 채운다
  let covered = new Set(picked.map((p) => verbForm(p.surface, p.headword)))
  while (picked.length < need) {
    let addedThisRound = false
    for (const [form, list] of byForm) {
      if (picked.length >= need) break
      if (covered.has(form)) continue
      while (list.length) {
        const next = list.shift()
        const key = inflectionKey(next.headword)
        if (!key || ledger.has(key)) continue // 다른 형태로 이미 뽑힌 말
        if (!allowed(next)) continue // 그 지문에서는 뽑을 만큼 뽑았다
        if (clashes(next, picked)) continue // 다른 문항 문장에 정답 형태가 드러난다
        ledger.add(key)
        onPick(next)
        picked.push(next)
        addedThisRound = true
        break
      }
    }
    if (!addedThisRound && !covered.size) break
    covered = new Set()
  }
  return picked
}

/**
 * 그 줄이 나온 지문의 이름. 출처 칸(passageLabel)을 먼저 보고 없으면 지문 번호를 쓴다 — 지문에 잇지 못한 줄도
 * 출처 칸은 남아 있다. 둘 다 없으면 빈 문자열이다 (어느 지문인지 모르는 줄에는 지문 상한을 걸지 않는다).
 */
export const passageKey = (row) => String(row?.passageLabel ?? '').trim() || String(row?.passageNo ?? '').trim()

/** 한 지문에서 뽑는 문항 수의 상한 — 그 지문 표제어 수의 절반(올림). 한 지문의 낱말이 대부분 출제되는 것을 막는다 */
export const passageCap = (headwords) => Math.ceil(headwords / 2)

/**
 * 지문마다 몇 문항을 뽑았는지 — 배정을 점검할 때 본다.
 * @param {Array} rows 단어장 (출제 대상이 아닌 고유명사는 세지 않는다)
 * @param {object} parts 배정 결과의 parts
 * @returns {Array<{passage: string, total: number, cap: number, drawn: number}>} 지문 이름을 아는 줄만
 */
export function passageLoads(rows, parts) {
  const loads = new Map()
  const at = (row) => {
    const passage = passageKey(row)
    if (!passage) return null
    if (!loads.has(passage)) loads.set(passage, { passage, total: 0, cap: 0, drawn: 0 })
    return loads.get(passage)
  }
  for (const row of (rows || []).filter((r) => r.headword && !r.properNoun)) {
    const load = at(row)
    if (load) load.total += 1
  }
  for (const [key, list] of Object.entries(parts || {})) {
    for (const row of key === 'III' ? list.all : list) {
      const load = at(row)
      if (load) load.drawn += 1
    }
  }
  return [...loads.values()].map((l) => ({ ...l, cap: passageCap(l.total) }))
}

/**
 * 한 문항도 나오지 않은 지문의 이름 — 단어장에 나온 순서대로. 화면이 배정 결과에 노란 줄로 알린다.
 * 배정은 그런 지문의 말을 먼저 고르지만(allocate 의 take), 지문 상한 · 어족 · PART 별 선호를 깨면서까지 채우지는 않아 남을 수 있다.
 */
export const missedPassages = (rows, parts) => passageLoads(rows, parts).filter((l) => l.drawn === 0).map((l) => l.passage)

const isPhraseRow = (row) => row.pos === '구' || isPhrase(row.surface || row.headword)
const isVerbRow = (row) => row.pos === '동' && !isPhraseRow(row)
/** PART IV 에 쓸 수 있는 동사 — 출처 문장에 문항 빈칸이 남아 있지 않아야 한다 */
const isQuizVerb = (row) => isVerbRow(row) && !hasQuestionBlank(row.sentence)
const countOf = (list) => (Array.isArray(list) ? list.length : 0)

/** 시드를 받는 난수 (mulberry32). 같은 시드면 같은 수열이 나와 배정을 다시 만들 수 있다. */
function seededRandom(seed) {
  let a = seed >>> 0
  return () => {
    a = (a + 0x6d2b79f5) >>> 0
    let t = a
    t = Math.imul(t ^ (t >>> 15), t | 1)
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61)
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296
  }
}

function shuffled(list, seed) {
  const random = seededRandom(seed)
  const out = [...list]
  for (let i = out.length - 1; i > 0; i -= 1) {
    const j = Math.floor(random() * (i + 1))
    ;[out[i], out[j]] = [out[j], out[i]]
  }
  return out
}

/**
 * @param {Array} rows 확정된 단어장
 * @param {{seed?: number}} [options] 시드가 있으면 후보 순서를 섞어 다른 배정을 낸다.
 *   규칙(까다로운 PART 먼저, 굴절형 중복 금지)은 그대로이고 앞에서부터 훑는 순서만 바뀐다.
 *   없으면 단어장 순서 그대로다 — 통계(stats)와 점검용이다. 시험지는 allocateShuffled 로 만든다.
 * @returns {{parts, stats, shortages, ok}}
 */
export function allocate(rows, { seed } = {}) {
  // 고유명사는 출제 대상이 아니다
  const usable = (rows || []).filter((r) => r.headword && !r.properNoun)
  const pool = seed == null ? usable : shuffled(usable, seed)

  const ledger = new Set()

  /*
   * 지문 상한 — 한 지문에서 뽑는 문항은 그 지문 표제어 수의 절반(올림)까지다 (여섯 PART 를 합쳐 센다).
   * 섞어서 뽑아도 우연히 한 지문에 몰린다 — 표제어 6개인 지문에서 5문항이 나오면 그 지문만 외운 학생이 유리하다.
   * 상한은 **문항 수를 못 채울 때만** 푼다: 뽑을 때마다 상한 안에서 선호를 끝까지 돌려 보고, 그래도 모자라면 상한 없이 다시 돈다.
   * 어느 지문인지 모르는 줄(출처 칸도 지문 번호도 없음)에는 걸지 않는다.
   */
  const headwordsIn = new Map()
  for (const row of usable) {
    const passage = passageKey(row)
    if (passage) headwordsIn.set(passage, (headwordsIn.get(passage) || 0) + 1)
  }
  const drawnFrom = new Map()
  const underCap = (row) => {
    const passage = passageKey(row)
    return !passage || (drawnFrom.get(passage) || 0) < passageCap(headwordsIn.get(passage))
  }
  /*
   * 어족 — 한 시험에서 같은 어족은 한 번만 낸다. 한 표제어가 다른 표제어의 파생어이거나 어간이 같으면(접두사 un- 을 붙인 꼴 포함),
   * 한 문항의 정답이 다른 문항의 보기 · 선지에 파생형으로 비친다. 단어장에 있는 것으로만 묶는다 (quizRules 의 wordFamilies).
   * 이미 뽑은 말과 같은 어족인 말은 **뒤로 미룬다** — 다른 선호와 같이, 후보가 모자라면 쓴다.
   * 순서는 지문 상한 다음이다: 상한 안에서 새 어족을 먼저, 상한 안에 새 어족이 없으면 겹치는 어족을, 그래도 모자라면 상한을 푼다.
   */
  const familyOf = wordFamilies(usable)
  const drawnFamilies = new Set()
  const newFamily = (row) => !familyOf.has(row) || !drawnFamilies.has(familyOf.get(row))

  /** 뽑은 줄을 센다 — 지문별 수와 어족 */
  const countDraw = (row) => {
    const passage = passageKey(row)
    if (passage) drawnFrom.set(passage, (drawnFrom.get(passage) || 0) + 1)
    if (familyOf.has(row)) drawnFamilies.add(familyOf.get(row))
  }

  /**
   * 뽑는 차례 [지문 상한을 지키는가, 새 어족만 뽑는가] — 앞 차례로 모자랄 때만 다음 차례로 간다.
   * 순위는 지문 상한 → 어족 → PART 별 선호 → 빠진 지문 → 섞은 순서다. 빠진 지문은 맨 안쪽(take)에서만 본다
   */
  const PHASES = [
    [true, true],
    [true, false],
    [false, true],
    [false, false],
  ]

  /**
   * 빠진 지문 — 아직 한 문항도 나오지 않은 지문의 줄인지. 어느 지문인지 모르는 줄은 아니다 (먼저 고를 까닭이 없다).
   * 섞기만 하면 시험지마다 지문 두세 개가 통째로 빠진다. 같은 조건의 말이 여럿이면 이런 지문의 말부터 고른다 (take).
   */
  const fromMissed = (row) => {
    const passage = passageKey(row)
    return Boolean(passage) && !drawnFrom.get(passage)
  }

  /**
   * 조건에 맞는 것을 need 개까지 고르고 대장에 올린다.
   * 이미 오른 말과 굴절형이 겹치면 건너뛴다 — 한 번의 선택 안에서도 마찬가지다.
   * (같은 표제어가 societies / society 처럼 두 줄로 들어와 있을 수 있다)
   * capped 면 지문 상한에 닿은 지문의 줄은 건너뛴다.
   *
   * 두 번 훑는다 — 먼저 빠진 지문의 줄만, 그다음 나머지. 한 줄을 뽑으면 그 지문은 더는 빠진 지문이 아니라
   * 첫 바퀴에서는 지문마다 하나씩만 뽑힌다. 이 선호는 **가장 뒤 순위**다: 조건(fits) · 지문 상한 · 어족 · PART 별 선호를
   * 모두 통과한 말 가운데서만 순서를 바꾼다. 그 규칙들을 깨면서까지 빠진 지문을 채우지는 않는다.
   */
  const take = (fits, need, capped) => {
    const picked = []
    for (const missedOnly of [true, false]) {
      for (const row of pool) {
        if (picked.length >= need) break
        if (missedOnly && !fromMissed(row)) continue
        if (!fits(row)) continue
        if (capped && !underCap(row)) continue
        const key = inflectionKey(row.headword)
        if (!key || ledger.has(key)) continue
        ledger.add(key)
        countDraw(row)
        picked.push(row)
      }
    }
    return picked
  }

  /**
   * 조건(fits)에 맞는 말 가운데 선호(tiers)에 드는 것부터 고른다. 앞선 선호로 모자라면 다음 선호로 내려가고,
   * 끝까지 모자라면 조건만 맞는 말로 채운다 — 선호는 **미루는** 것이지 빼는 것이 아니다. 문항 수가 먼저다.
   * capped 는 지문 상한을 지킬지, fresh 는 이미 뽑은 말과 어족이 겹치지 않는 말만 고를지다.
   * 어족은 뽑을 때마다 다시 본다 — 한 번에 둘을 고를 때 서로 같은 어족인 말도 걸러진다.
   */
  const takeTiers = (fits, tiers, need, capped, fresh) => {
    const picked = []
    for (const prefer of [...tiers, () => true]) {
      if (picked.length >= need) break
      picked.push(...take((r) => fits(r) && prefer(r) && (!fresh || newFamily(r)), need - picked.length, capped))
    }
    return picked
  }

  /** 차례(PHASES)마다 선호 순서대로 고른다 — 지문 상한 안의 새 어족부터, 모자라면 다음 차례로. */
  const takeBy = (fits, tiers, need) => {
    const picked = []
    for (const [capped, fresh] of PHASES) picked.push(...takeTiers(fits, tiers, need - picked.length, capped, fresh))
    return picked
  }
  // 하이픈으로 이은 조어는 출처 문장 밖에서 뜻이 서지 않는다 — PART II(영영풀이) · VI(이야기)에서 뒤로 미룬다
  const plainWord = (r) => !isHyphenCompound(r.headword)

  /**
   * 다섯을 고르되 **품사가 하나뿐인 말이 없게** 한다 — 다섯이 모두 같은 품사이거나 3 + 2 다 (PART VI).
   * 보기 다섯 가운데 동사가 하나뿐이면 동사 자리 빈칸은 뜻을 몰라도 그 말이다.
   *
   * 조합(품사 하나 × 5, 품사 둘 × 3 + 2)마다 그 품사의 말을 앞에서부터 집어, 가장 앞쪽 말들로 된 조합을 쓴다.
   * 후보 순서가 섞은 순서라 시험지마다 달라진다. 찾는 순서는 차례(PHASES)마다 선호에 드는 말 → 모든 말이다 —
   * 지문 상한 안의 새 어족에서 먼저 찾는다. 어디서도 못 찾으면 null — 부르는 쪽이 품사 규칙을 미루고 지금처럼 채운다.
   * 품사 칸이 빈 줄은 여기서 쓰지 않는다 (무슨 품사인지 몰라 짝을 맞출 수 없다).
   */
  const takeNoLonePos = (fits, tiers) => {
    const seen = new Set()
    const ordered = []
    // 같은 선호 안에서는 빠진 지문의 말을 앞에 둔다 — 지문마다 맨 앞의 한 줄만 (그 줄을 뽑으면 그 지문은 더는 빠진 지문이 아니다).
    // 조합은 앞쪽 말들로 된 것을 고르므로, 품사 규칙이 서는 조합 가운데 빠진 지문을 더 많이 채우는 쪽이 뽑힌다
    const led = new Set()
    const leads = (row) => fromMissed(row) && !led.has(passageKey(row)) && Boolean(led.add(passageKey(row)))
    ;[...tiers, () => true].forEach((prefer, tier) => {
      const fitting = []
      for (const row of pool) {
        if (!row.pos || !fits(row) || !prefer(row)) continue
        const key = inflectionKey(row.headword)
        if (!key || ledger.has(key) || seen.has(key)) continue
        seen.add(key)
        fitting.push(row)
      }
      const front = new Set(fitting.filter(leads))
      for (const row of [...front, ...fitting.filter((r) => !front.has(r))]) ordered.push({ row, tier, rank: ordered.length })
    })

    const bestOf = (items, capped, fresh) => {
      const byPos = new Map()
      for (const item of items) {
        if (!byPos.has(item.row.pos)) byPos.set(item.row.pos, [])
        byPos.get(item.row.pos).push(item)
      }
      // 그 품사에서 앞에서부터 count 개. 지문 상한 · 어족은 이 조합이 이미 집은 것까지 세어, 넘기거나 겹치는 줄을 건너뛴다
      const headOf = (pos, count, drawn, families) => {
        const out = []
        for (const item of byPos.get(pos)) {
          if (out.length === count) break
          const family = familyOf.get(item.row)
          if (fresh && family && families.has(family)) continue
          const passage = passageKey(item.row)
          if (capped && passage) {
            if ((drawn.get(passage) || 0) >= passageCap(headwordsIn.get(passage))) continue
            drawn.set(passage, (drawn.get(passage) || 0) + 1)
          }
          if (family) families.add(family)
          out.push(item)
        }
        return out.length === count ? out : null
      }
      let best = null
      const consider = (shape) => {
        const drawn = new Map(drawnFrom)
        const families = new Set(drawnFamilies)
        const chosen = []
        for (const [pos, count] of shape) {
          const got = headOf(pos, count, drawn, families)
          if (!got) return
          chosen.push(...got)
        }
        const score = chosen.reduce((sum, c) => sum + c.rank, 0)
        if (!best || score < best.score) best = { score, chosen }
      }
      const kinds = [...byPos.keys()]
      for (const p of kinds) {
        consider([[p, 5]])
        for (const q of kinds) if (q !== p) consider([[p, 3], [q, 2]])
      }
      return best ? best.chosen.sort((a, b) => a.rank - b.rank).map((c) => c.row) : null
    }

    for (const [capped, fresh] of PHASES) {
      for (let tier = 0; tier <= tiers.length; tier += 1) {
        const chosen = bestOf(ordered.filter((o) => o.tier <= tier), capped, fresh)
        if (!chosen) continue
        for (const row of chosen) {
          ledger.add(inflectionKey(row.headword))
          countDraw(row)
        }
        return chosen
      }
    }
    return null
  }

  const parts = {}

  // IV — 동사. 어구는 형태 변형 문항에 맞지 않아 제외한다.
  // 출처 문장에 요약문 빈칸 (A)·(B) 가 남은 동사도 뺀다 — 문항에 빈칸이 둘 찍힌다 (Week 09 검수 24번)
  //
  // 다섯 문장은 **서로 다른 지문**에서 고른다. PART IV 는 지문 문장을 그대로 싣는데, 같은 지문의 두 문장(특히 이어진 두 문장)이
  // 함께 나오면 글의 흐름이 이어져 두 빈칸의 답이 서로 바뀌어 들어가기 쉽다. 동사가 몇 지문에 몰려 다섯을 못 채울 때만
  // 같은 지문에서 더 뽑는다. 어느 지문인지 모르는 줄에는 걸지 않는다
  const verbs = pool.filter(isQuizVerb)
  parts.IV = []
  const sharesPassage = (row) => Boolean(passageKey(row)) && parts.IV.some((p) => passageKey(p) === passageKey(row))
  // 다른 지문 · 지문 상한 안 · 새 어족에서 다섯을 못 채웠으면 다음 차례로 넘어가 이어 뽑는다
  for (const apart of [true, false]) {
    for (const [capped, fresh] of PHASES) {
      if (parts.IV.length >= 5) break
      const allowed = (r) => (!apart || !sharesPassage(r)) && (!capped || underCap(r)) && (!fresh || newFamily(r))
      takeDiverseVerbs(verbs, 5, ledger, { allowed, onPick: countDraw, picked: parts.IV, apartBy: apart ? passageKey : null })
    }
  }

  // III — 파생 2 · 유의 1 · 반의 2. 세 갈래를 각각 채운다
  // 파생어 두 문항은 같은 유형이 되지 않게 고른다 — 둘째는 첫째와 "어느 후보를 골라도 같은 방식" 인 말을 건너뛴다
  // (완성반 Week 02 검수 16 · 17번: archival → archive, rhetorical → rhetoric — 둘 다 -al 을 떼는 후보뿐이었다).
  // 그런 말밖에 없으면 그대로 채운다 — 문항 수가 먼저이고, 검사(derivativeGuard)가 짚는다
  //
  // 단어장 파생어가 -ly 부사뿐인 말은 두 문항 모두에서 뒤로 미룬다 — 정답이 형용사에 -ly 만 붙인 부사가 되어
  // 관계를 몰라도 맞힌다. 다른 어미의 파생어가 있는 말이 모자랄 때만 쓴다 (검사의 "단순 -ly 파생" 이 짚는다).
  // 반대 방향도 같다 — 표제어가 -ly 부사이고 파생어가 거기서 -ly 만 뗀 말뿐이면 정답이 -ly 만 뗀 형용사가 된다 (onlyLyAdverbs 가 함께 본다)
  const hasDerivative = (r) => countOf(r.derivatives) >= 1
  const beyondLy = (r) => !onlyLyAdverbs(r)
  const kindsOf = (r) => answerKinds(r.headword, (r.derivatives || []).map((d) => d.word))
  const derivative = takeBy(hasDerivative, [beyondLy], 1)
  if (derivative.length) {
    const firstKinds = kindsOf(derivative[0])
    const differs = (r) => !forcedSameKind(firstKinds, kindsOf(r))
    derivative.push(...takeBy(hasDerivative, [(r) => beyondLy(r) && differs(r), beyondLy, differs], 1))
  }
  const synonym = takeBy((r) => countOf(r.synonyms) >= 1, [], 1)
  const antonym = takeBy((r) => countOf(r.antonyms) >= 1, [], 2)
  parts.III = { derivative, synonym, antonym, all: [...derivative, ...synonym, ...antonym] }

  // II — 품사로 답을 추론하지 못하도록 형용사·부사로 통일. 하이픈 조어는 미룬다 (풀 뜻이 지문 밖에 없다)
  parts.II = takeBy((r) => r.pos === '형' || r.pos === '부', [plainWord], 5)

  // V — 유의어 2개. 반의어 보유는 조건이 아니다 (오답은 밖에서 조달해도 된다)
  parts.V = takeBy((r) => countOf(r.synonyms) >= 2, [], 5)

  // VI — 보기 낱말을 원형 그대로 넣으므로 어구는 뺀다. 하이픈 조어는 미룬다 (새 이야기에 넣을 자리가 없다).
  // 정답 다섯은 품사가 하나뿐인 말이 없게 고른다 — 그런 말이 있으면 그 빈칸은 품사만으로 풀린다.
  // 그렇게 고를 후보가 모자라면 품사 규칙을 미루고 채운다 (문항 수가 먼저다)
  const storyWord = (r) => !isPhraseRow(r)
  parts.VI = takeNoLonePos(storyWord, [plainWord]) || takeBy(storyWord, [plainWord], 5)

  // I — 어구를 먼저 담고 남은 자리는 다른 말로 채운다.
  // PART IV 문장에 나오는 말은 뒤로 미룬다 — 학생이 써야 하는 정답이 PART IV 문장에 그대로 보인다
  // (Week 03 검수: PART IV 23 · 24 · 25번에 PART I 정답 value proposition · niche · concept creep).
  // 그런 말을 빼고 10개를 못 채우면 그때 채운다 — 정답 노출 검사(answerExposures)가 짚는다
  //
  // 그 안에서는 **뜻이 하나로 좁혀지는 말부터** 쓴다. 우리말 뜻만 보고 쓰는 문항이라 단어장 유의어가 같은 낱말 수로
  // 들어맞으면 그 유의어도 답이 된다 (실력반 Week 01 검수: "험담을 늘어놓다 (2)" → dish dirt · spread gossip).
  // 유의어가 없는 말 → 낱말 수가 같은 유의어가 없는 말 → 하나뿐인 말 → 나머지 순으로 고른다.
  // 뜻까지 겹치는지는 글자로 알 수 없어 낱말 수로만 가른다 — 남은 것은 PART I 점검(AI)이 짚는다
  //
  // 하이픈 조어는 그 순서를 한 바퀴 돈 뒤에 온다. II · VI 에서 미룬 조어는 유의어가 없는 경우가 많아, 그대로 두면
  // "유의어 없는 말 먼저" 에 걸려 시험지마다 PART I 에 든다 (feast-of-digits). 답이 하나이긴 하므로 유의어가 겹치는 말보다는 앞이다
  const ivSentences = parts.IV.map((r) => r.sentence)
  const hidden = (r) => !ivSentences.some((s) => mentions(s, r))
  const narrow = [(r) => !countOf(r.synonyms), (r) => rivalSynonyms(r) === 0, (r) => rivalSynonyms(r) === 1]
  const narrowFirst = [...narrow.map((fits) => (r) => plainWord(r) && fits(r)), ...narrow]
  //
  // 지문 상한은 PART I 전체에 걸쳐 본다 — 어구 넷을 채우려고 상한을 풀지 않는다. 상한 안에서 어구 → 남은 말을 담고,
  // 열을 못 채웠을 때만 상한을 풀어 같은 순서로 더 담는다. PART IV 문장에 나오는 말은 그 뒤다 (정답 노출이 지문 몰림보다 나쁘다)
  //
  // 지문 상한이 "좁혀지는 말부터" 보다 먼저다 — 사용자 결정 (2026-11-28). 상한 안에 좁혀지는 말이 떨어지면, 상한 밖에 그런 말이
  // 남아 있어도 상한 안의 유의어가 겹치는 말을 쓴다. 실제 단어장에서 그런 시험지가 2% → 10% 로 늘지만 상한을 넘기는 시험지는 없다.
  // 겹치는 문항은 PART I 점검이 채점 참고에 올린다. 순서를 뒤집지 말 것
  const one = []
  for (const [capped, fresh] of PHASES) {
    const phraseRoom = Math.min(10 - one.length, 4 - one.filter(isPhraseRow).length)
    one.push(...takeTiers((r) => isPhraseRow(r) && hidden(r), narrowFirst, phraseRoom, capped, fresh))
    one.push(...takeTiers(hidden, narrowFirst, 10 - one.length, capped, fresh))
  }
  one.push(...takeBy(() => true, narrowFirst, 10 - one.length))
  parts.I = one

  const got = { ...parts, III: parts.III.all }
  const shortages = PARTS.filter((p) => countOf(got[p.key]) < p.need).map((p) => ({
    part: p.key,
    label: p.label,
    got: countOf(got[p.key]),
    need: p.need,
    why: p.why,
  }))

  return {
    parts,
    stats: summarize(usable, rows || []),
    shortages,
    ok: shortages.length === 0,
    // PART III 은 세 갈래가 각각 채워져야 한다
    thirdDetail: {
      derivative: { got: derivative.length, need: 2 },
      synonym: { got: synonym.length, need: 1 },
      antonym: { got: antonym.length, need: 2 },
    },
  }
}

/**
 * 시험지를 만들 때 쓰는 배정 — 단어장을 **반드시 섞은 뒤** 뽑는다.
 *
 * 섞지 않으면 여섯 PART 가 모두 단어장 앞에서부터 채워, 35문항이 앞 35줄 안팎에서 끝난다. 단어장 순서가 곧
 * 지문 순서라 뒤쪽 지문은 한 문항도 나오지 않는다 (11/27 내려받기 폴더 단어장 21개로 잼 — 섞지 않으면 문항의
 * 92% 가 단어장 앞 40% 에서 나오고 지문 18.5개 중 9.3개가 빠진다. 섞으면 5등분이 20% 씩이고 2.4개가 빠진다).
 * 섞기만 해서 남던 빠진 지문은 "같은 조건이면 빠진 지문의 말부터" 로 줄인다 (allocate 의 take — 11/29 검수 단어장 여덟 개로
 * 잰 값은 시험지마다 평균 2.1개 → 0.1개). 그래도 남은 지문은 화면이 이름을 알린다 (missedPassages).
 *
 * 시드를 받지 않고 여기서 뽑는다 — 시험지를 만드는 쪽이 시드를 빠뜨려 섞지 않고 배정할 길을 두지 않는다.
 * 뽑은 시드는 돌려준다. allocate(rows, { seed }) 에 넣으면 같은 배정이 다시 나온다.
 *
 * @param {Array} rows 확정된 단어장
 * @param {() => number} [random] 0 이상 1 미만의 난수. 점검할 때만 바꿔 넣는다.
 * @returns {{seed: number} & ReturnType<typeof allocate>}
 */
export function allocateShuffled(rows, random = Math.random) {
  const seed = Math.floor(random() * 2 ** 31)
  return { seed, ...allocate(rows, { seed }) }
}

/**
 * 문항 수를 못 채운 PART 하나에 대해 "무엇이 몇 개 모자라고, 어떻게 채우는지".
 * 예전에는 "조건에 맞는 낱말이 없습니다" 한 줄이라 무엇을 해야 할지 알 수 없었다.
 *
 * fix 는 화면이 고를 처방이다.
 * - more    : 그런 표제어가 단어장에 모자라다 → 표제어를 더 골라야 한다
 * - fill    : 표제어는 있는데 칸(파생어 · 유의어 · 반의어)이 비었다 → 3단계 표에서 채울 수 있다
 * - shuffle : 단어장에는 충분한데 다른 PART 와 겹쳐 모자랐다 → 배정을 다시 해 볼 만하다
 *
 * @param {{part: string, got: number, need: number}} shortage allocate 의 shortages 한 칸
 * @param {ReturnType<typeof summarize>} stats
 * @param {object} thirdDetail allocate 의 thirdDetail
 * @returns {{ text: string, fix: 'more'|'fill'|'shuffle' }}
 */
export function shortageAdvice(shortage, stats, thirdDetail) {
  const lack = (have, need) => Math.max(0, need - have)
  const short = stats.usable < stats.required
  switch (shortage.part) {
    case 'IV':
      if (stats.verbs < 5 && stats.blankVerbs > 0 && stats.verbs + stats.blankVerbs >= 5) {
        return {
          text: `동사 ${stats.blankVerbs}개는 출처 문장에 요약문 빈칸 (A)·(B) 가 남아 쓰지 못했습니다. 엑셀에서 그 문장을 고쳐 다시 불러오면 쓸 수 있습니다.`,
          fix: 'fill',
        }
      }
      return stats.verbs < 5
        ? { text: `동사 표제어가 ${stats.verbs}개뿐입니다. ${lack(stats.verbs, 5)}개 더 있어야 합니다.`, fix: 'more' }
        : { text: `동사는 ${stats.verbs}개 있지만 형태가 같은 말끼리 겹쳐 모자랐습니다.`, fix: 'shuffle' }
    case 'III': {
      const parts = []
      let fill = false
      for (const [key, name, have] of [
        ['derivative', '파생어', stats.withDerivatives],
        ['synonym', '유의어', stats.withSynonyms],
        ['antonym', '반의어', stats.withAntonyms],
      ]) {
        const d = thirdDetail?.[key]
        if (!d || d.got >= d.need) continue
        parts.push(`${name}가 달린 말 ${d.need - d.got}개`)
        if (have < d.need) fill = true
      }
      return {
        text: `${parts.join(' · ') || '관계어가 달린 말'}가 더 필요합니다.${fill ? ' 3단계 표에서 그 칸을 채울 수 있습니다.' : ''}`,
        fix: fill ? 'fill' : 'shuffle',
      }
    }
    case 'II':
      return stats.adjAdv < 5
        ? { text: `형용사 · 부사 표제어가 ${stats.adjAdv}개뿐입니다. ${lack(stats.adjAdv, 5)}개 더 있어야 합니다.`, fix: 'more' }
        : { text: `형용사 · 부사는 ${stats.adjAdv}개 있지만 앞 PART 가 먼저 썼습니다.`, fix: 'shuffle' }
    case 'V':
      return stats.withSynonyms2 < 5
        ? {
            text: `유의어가 2개 달린 표제어가 ${stats.withSynonyms2}개뿐입니다. 3단계 표에서 유의어를 채울 수 있습니다.`,
            fix: 'fill',
          }
        : { text: `유의어가 2개 달린 말은 ${stats.withSynonyms2}개 있지만 앞 PART 가 먼저 썼습니다.`, fix: 'shuffle' }
    default:
      // VI · I 은 앞 PART 들이 쓰고 남은 말로 채운다 — 대개 표제어 수 자체가 모자란 것이다
      return short
        ? {
            text: shortage.got
              ? `앞 PART 들이 쓰고 남은 표제어가 ${shortage.got}개뿐입니다. 표제어가 더 있어야 합니다.`
              : '앞 PART 들이 다 써서 남은 표제어가 없습니다. 표제어가 더 있어야 합니다.',
            fix: 'more',
          }
        : { text: '앞 PART 들과 겹쳐 모자랐습니다.', fix: 'shuffle' }
  }
}

/** 배정이 가능한지 미리 가늠하게 해주는 숫자들. 부족하면 어디가 모자란지 바로 보인다. */
export function summarize(usable, all) {
  const byPos = {}
  for (const row of usable) byPos[row.pos || '?'] = (byPos[row.pos || '?'] || 0) + 1

  const verbForms = {}
  for (const row of usable.filter(isQuizVerb)) {
    const form = verbForm(row.surface, row.headword)
    verbForms[form] = (verbForms[form] || 0) + 1
  }

  return {
    total: all.length,
    usable: usable.length,
    properNoun: all.length - usable.filter((r) => r.headword).length,
    byPos,
    verbs: usable.filter(isQuizVerb).length,
    /** 동사지만 출처 문장에 문항 빈칸이 남아 PART IV 에 못 쓰는 것 */
    blankVerbs: usable.filter((r) => isVerbRow(r) && hasQuestionBlank(r.sentence)).length,
    verbForms,
    adjAdv: usable.filter((r) => r.pos === '형' || r.pos === '부').length,
    phrases: usable.filter(isPhraseRow).length,
    withDerivatives: usable.filter((r) => countOf(r.derivatives) >= 1).length,
    withSynonyms: usable.filter((r) => countOf(r.synonyms) >= 1).length,
    withSynonyms2: usable.filter((r) => countOf(r.synonyms) >= 2).length,
    withAntonyms: usable.filter((r) => countOf(r.antonyms) >= 1).length,
    /** 6개 PART 가 요구하는 총 표제어 수 */
    required: PARTS.reduce((sum, p) => sum + p.need, 0),
  }
}
