/**
 * 브라우저 없이 핵심 로직만 점검한다.
 *   node tools/smoke-test.mjs
 */
import mammoth from 'mammoth'
import { readFile } from 'node:fs/promises'
import { splitPassages, splitSentences, sentenceAt } from '../src/lib/passages.js'
import { tokenize, surfaceOf, locateSurface } from '../src/lib/tokenize.js'
import { guessPos, guessLevel, summarize } from '../src/lib/posLite.js'
import { parseGoogleLink, downloadUrls, fileNameFrom, fileNameFor } from '../server/googleLink.js'
import { allocate, allocateShuffled, verbForm } from '../src/lib/quizAllocate.js'

let failures = 0
const check = (label, cond, detail = '') => {
  console.log(`${cond ? '  ok  ' : ' FAIL '} ${label}${detail ? ` — ${detail}` : ''}`)
  if (!cond) failures += 1
}

/* 1. docx 추출 + 지문 분할 --------------------------------------- */
console.log('\n[1] docx 추출 · 지문 분할')
const buffer = await readFile('samples/샘플지문.docx')
const { value: text } = await mammoth.extractRawText({ buffer })
check('docx 텍스트 추출', text.length > 500, `${text.length}자`)

const { passages, method } = splitPassages(text)
check('지문 4개로 분할', passages.length === 4, `${passages.length}개 / method=${method}`)
check('영어 본문에 한글 없음', passages.every((p) => !/[가-힣]/.test(p.english)))
check('한글 해석 분리됨', passages.every((p) => /[가-힣]/.test(p.korean)))
check('지문 번호 표시 제거됨', passages.every((p) => !/^\d+\./.test(p.english)), passages[0].english.slice(0, 40))

/* 2. 토큰화 · 선택 ---------------------------------------------- */
console.log('\n[2] 토큰화 · 표제어 선택')
const p1 = passages[0]
const tokens = tokenize(p1.english)
check('토큰 원문 복원', tokens.map((t) => t.text).join('') === p1.english)

const wordTokens = tokens.filter((t) => t.isWord)
const single = surfaceOf(p1.english, tokens, wordTokens[0].i, wordTokens[0].i)
check('단일 단어 선택', single.surface === wordTokens[0].text, single.surface)

const phrase = surfaceOf(p1.english, tokens, wordTokens[2].i, wordTokens[4].i)
check('드래그 어구 선택', /\s/.test(phrase.surface), phrase.surface)

const trimmed = surfaceOf(p1.english, tokens, wordTokens[2].i - 1, wordTokens[4].i + 1)
check('양끝 공백·부호 잘라냄', trimmed.surface === phrase.surface, trimmed.surface)

/* 3. AI 응답 문자열 → 토큰 위치 되찾기 ---------------------------- */
console.log('\n[3] AI surface 매칭')
for (const probe of ['absorption', 'lose track of time', 'Absorption', 'effortless  control']) {
  const hit = locateSurface(p1.english, tokens, probe)
  check(`"${probe}" 위치 확인`, Boolean(hit), hit ? p1.english.slice(hit.start, hit.end) : '못 찾음')
}
check('없는 표현은 null', locateSurface(p1.english, tokens, 'quantum entanglement') === null)

/* 4. 문장 분리 · 출처 문장 --------------------------------------- */
console.log('\n[4] 문장 분리')
const sents = splitSentences(p1.english)
check('문장 4개', sents.length === 4, `${sents.length}개`)
const at = locateSurface(p1.english, tokens, 'effortless control')
check('출처 문장 추출', sentenceAt(p1.english, at.start).includes('effortless control'))
check(
  '약어에서 안 끊김',
  splitSentences('Dr. Kim arrived at 9 a.m. He was late.').length === 2,
  JSON.stringify(splitSentences('Dr. Kim arrived at 9 a.m. He was late.'))
)
// 사람 이름의 머리글자(대문자 낱말 + 대문자 한 글자 + 마침표)에서는 끊지 않는다 — 성부터가 다음 문장이 되면 앞 문장을 붙일 때 잘린 문장이 실린다
const initialText = 'A report by Mina K. Park and Jun Seo drew wide attention. The team tested forty students.'
const initialSents = splitSentences(initialText)
check('이름 머리글자에서 안 끊김', initialSents.length === 2 && initialSents[0] === 'A report by Mina K. Park and Jun Seo drew wide attention.', JSON.stringify(initialSents))
check('머리글자 뒤의 낱말로 찾아도 온 문장이 나온다', sentenceAt(initialText, initialText.indexOf('Park')) === initialSents[0])
check('앞 낱말이 소문자로 시작하면 머리글자가 아니다 — 문장의 끝', splitSentences('She picked option B. Then she left.').length === 2, JSON.stringify(splitSentences('She picked option B. Then she left.')))
check('머리글자로 글이 끝나도 문장을 잃지 않는다', splitSentences('The prize went to Mina K.').join('|') === 'The prize went to Mina K.')

/* 5. 품사 추정 (문맥) · 난이도 · 메타 집계 ------------------------ */
console.log('\n[5] 품사 추정 (문맥 기반)')
const POS_CASES = [
  ['absorption', 'a state of complete absorption in a challenging activity', '명사'],
  ['significantly', 'contributes significantly to overall well-being', '부사'],
  ['challenging', 'absorption in a challenging activity', '형용사'],
  ['lose track of time', 'they lose track of time and experience control', '어구'],
  ['immersed', 'individuals are immersed in a flow state', '동사'],
  ['matches', 'when the level of challenge matches the level of skill', '동사'],
  ['underpins', 'Biodiversity underpins the functioning of ecosystems', '동사'],
  ['safeguard', 'not merely a concern but an essential safeguard for civilization', '명사'],
  ['erode', 'an overreliance on inference may erode the interpretive judgment', '동사'],
  ['compelling', 'The most compelling results tend to emerge later', '형용사'],
  ['reshaped', 'Urbanization has dramatically reshaped human societies', '동사'],
  ['spring', 'New ideas often spring from the collision of disciplines', '동사'],
  ['pressing', 'one of the most pressing concerns of our time', '형용사'],
  ['degradation', 'housing shortages, environmental degradation, and inequality', '명사'],
]
let posOk = 0
for (const [word, sentence, want] of POS_CASES) {
  const got = guessPos(word, sentence)
  if (got === want) posOk += 1
  check(`${word} → ${want}`, got === want, got)
}
check('미상이 하나도 없음', POS_CASES.every(([w, s]) => guessPos(w, s) !== '미상'))
check('문장 없이도 미상 없음', ['erode', 'safeguard', 'underpins'].every((w) => guessPos(w) !== '미상'))
console.log(`  문맥 품사 정확도: ${posOk}/${POS_CASES.length}`)

console.log('\n[5-2] 난이도 추정')
check('기초 단어 → 하', guessLevel('match') === '하', guessLevel('match'))
check('짧지만 기초 아님 → 중 이상', guessLevel('erode') !== '하', guessLevel('erode'))
check('4음절 → 상', guessLevel('degradation') === '상', guessLevel('degradation'))
check('접사 있는 3음절 → 중', guessLevel('effortless') === '중', guessLevel('effortless'))
check('긴 어구 → 상', guessLevel('lose track of time') === '상', guessLevel('lose track of time'))
check('구동사 → 중', guessLevel('sift through') === '중', guessLevel('sift through'))
check('5음절 → 상', guessLevel('overreliance') === '상', guessLevel('overreliance'))

console.log('\n[5-3] 메타 집계')
const stats = summarize([
  { surface: 'absorption', passageNo: 1, pos: '명사', level: '중' },
  { surface: 'lose track of', passageNo: 1, pos: '어구', level: '상' },
  { surface: 'significantly', passageNo: 2, pos: '부사', level: '중' },
])
check('집계 총계', stats.total === 3)
check('어구 개수', stats.phrases === 1)
check('지문별 분포', JSON.stringify(stats.byPassage) === '[{"no":1,"count":2},{"no":2,"count":1}]')
check(
  '난이도 집계',
  JSON.stringify(stats.levelCounts) === '[{"level":"상","count":1},{"level":"중","count":2},{"level":"하","count":0}]',
  JSON.stringify(stats.levelCounts)
)

/* 6. 다른 형식의 지문 파일 --------------------------------------- */
console.log('\n[6] 번호 없는 파일 (빈 줄 구분)')
const noMarker = `${passages[0].english}\n${passages[0].korean}\n\n${passages[1].english}\n${passages[1].korean}`
const r2 = splitPassages(noMarker)
check('번호 없어도 2개로 분할', r2.passages.length === 2, `${r2.passages.length}개 / method=${r2.method}`)

// 올림포스 문항 꼴: 꼬리표 머리 → 지문 → 각주 → 문항 번호·발문 → 문장 선지.
// 머리표가 "예제 01~02"에서 "PR-21-01~03"으로 바뀌며 번호가 다시 1부터 시작하고,
// 지문 뒤의 문항 번호는 원본에서부터 1, 2, 1, 4, 3 으로 어긋나 있다.
console.log('\n[6-2] 꼬리표 머리 · 지문 뒤 발문')
const enBody = (k) => `Body ${k} opens with a claim about learning. It then explains the claim with care. Finally it ends here.`
const choices = (k) => [1, 2, 3, 4, 5].map((c) => `${'①②③④⑤'[c - 1]} Choice ${c} of item ${k} is a full sentence.`).join('\n\n')
const item = (head, k, qno) =>
  `${head}\n\n${enBody(k)}\n\n*claim: 주장\n\n${qno}. 밑줄 친 ends here가 다음 글에서 의미하는 바로 가장 적절한 것은?\n\n${choices(k)}`
const workbook = [
  'QN 21: 함축적 의미',
  item('21_기출 예제 01', 1, 1),
  item('21_기출 예제 02', 2, 2),
  item('PR-21-01', 3, 1),
  item('PR-21-02', 4, 4),
  item('PR-21-03', 5, 3),
].join('\n\n')
const r3 = splitPassages(workbook)
check('두 묶음 합쳐 5개', r3.passages.length === 5, `${r3.passages.length}개 / ${r3.markerStyle}`)
check('묶음마다 첫 머리 표시', r3.markerSections.map((s) => s.sample).join(',') === '21_기출 예제 01,PR-21-01',
  JSON.stringify(r3.markerSections))
check('지문마다 제 본문', r3.passages.every((p, i) => p.english === enBody(i + 1)), r3.passages.map((p) => p.english.slice(0, 12)).join(' / '))

// 발문이 앞서지 않은 ①~⑤ 줄은 무관한 문장 문항처럼 지문 자체일 수 있으니 남긴다.
const numbered = `1.\nIntro sentence here.\n① First claim is made.\n② Second claim follows.\n③ Third claim closes.\n\n2.\n${enBody(9)}`
const r4 = splitPassages(numbered)
check('발문 없는 ①~③ 문장은 지문으로 남김', r4.passages[0]?.english.includes('Third claim closes.'), r4.passages[0]?.english)

/* 7. XLSX 워크북 --------------------------------------------- */
console.log('\n[7] XLSX 생성')
const { buildWorkbook, COLUMNS } = await import('../src/lib/exportXlsx.js')
const sampleRows = [
  {
    id: 'r1', passageNo: 1, surface: 'immersed', sentence: sents[1],
    headword: 'immerse', normalizationNote: '수동태 과거분사', pos: '동', meaning: '몰두하다',
    // 두 번째 파생어는 뜻이 없는 옛 꼴 — 뜻을 달기 전에 만든 단어장도 그대로 오가야 한다
    derivatives: [{ word: 'immersion', pos: '명', meaning: '몰입' }, { word: 'immersive', pos: '형' }],
    synonyms: [{ word: 'absorb' }, { word: 'engross' }],
    antonyms: [],
  },
  {
    id: 'r2', passageNo: 1, surface: 'lose track of time', sentence: sents[1],
    headword: 'lose track of time', normalizationNote: '', pos: '구', meaning: '시간 가는 줄 모르다',
    derivatives: [], synonyms: [{ word: 'become unaware of time' }],
    antonyms: [{ word: 'keep track of time', confidence: 5 }],
  },
]
const wb = buildWorkbook(sampleRows, { title: '정상JLS 심화단어장 — 점검' })
const buf = await wb.xlsx.writeBuffer()
check('워크북 바이트 생성', buf.byteLength > 3000, `${buf.byteLength} bytes`)

const { default: ExcelJS } = await import('exceljs')
const reread = new ExcelJS.Workbook()
await reread.xlsx.load(buf)
const ws = reread.getWorksheet('심화단어장')
check('시트 이름', Boolean(ws))
const col = (key) => COLUMNS.findIndex((c) => c.key === key) + 1
check('열 구성', COLUMNS.map((c) => c.header).join(',') === '번호,표제어,품사,뜻,파생어,유의어,반의어,출처,출처 문장',
  COLUMNS.map((c) => c.header).join(','))
check('헤더 행', ws.getRow(2).getCell(col('meaning')).value === '뜻', String(ws.getRow(2).getCell(col('meaning')).value))
check('표제어 셀', ws.getRow(3).getCell(col('headword')).value === 'immerse', String(ws.getRow(3).getCell(col('headword')).value))
check('품사 한 글자', ws.getRow(3).getCell(col('pos')).value === '동', String(ws.getRow(3).getCell(col('pos')).value))
check('뜻 셀', ws.getRow(3).getCell(col('meaning')).value === '몰두하다', String(ws.getRow(3).getCell(col('meaning')).value))
check('어구 품사', ws.getRow(4).getCell(col('pos')).value === '구', String(ws.getRow(4).getCell(col('pos')).value))
check(
  '파생어 셀 줄바꿈',
  ws.getRow(3).getCell(col('derivatives')).value === 'immersion (명) 몰입\nimmersive (형)',
  JSON.stringify(ws.getRow(3).getCell(col('derivatives')).value)
)
check('파생어 셀 wrapText', ws.getRow(3).getCell(col('derivatives')).alignment?.wrapText === true)

const { parseDerivatives } = await import('../src/lib/exportXlsx.js')
const DERIV_CASES = [
  ['development (명) 발전', [{ word: 'development', pos: '명', meaning: '발전' }]],
  ['development (명)', [{ word: 'development', pos: '명' }]],
  ['development 발전', [{ word: 'development', pos: '', meaning: '발전' }]],
  ['make up (동) 구성하다', [{ word: 'make up', pos: '동', meaning: '구성하다' }]],
  ['erosion (명) 침식, erosive (형) 침식성의',
    [{ word: 'erosion', pos: '명', meaning: '침식' }, { word: 'erosive', pos: '형', meaning: '침식성의' }]],
  // 뜻 안의 쉼표는 구분자가 아니다
  ['development (명) 발전, 개발', [{ word: 'development', pos: '명', meaning: '발전, 개발' }]],
]
for (const [text, want] of DERIV_CASES) {
  const got = parseDerivatives(text)
  check(`파생어 읽기 "${text}"`, JSON.stringify(got) === JSON.stringify(want), JSON.stringify(got))
}

const { withShortMeaning } = await import('../src/lib/aiClient.js')
const shortOf = (meaning) => withShortMeaning({ word: 'w', pos: '명', meaning }).meaning
check('파생어 뜻은 첫 뜻만', shortOf('발전, 개발') === '발전', shortOf('발전, 개발'))
check('파생어 뜻의 괄호 설명 제거', shortOf('발전(發展)') === '발전', shortOf('발전(發展)'))
check('빈 뜻은 키를 두지 않음', !('meaning' in withShortMeaning({ word: 'w', pos: '명', meaning: ' ' })))
// 번호만 적는다. 칸 이름이 이미 "출처"라 "지문"을 덧붙일 이유가 없다.
check('출처 셀', ws.getRow(4).getCell(col('source')).value === '1', String(ws.getRow(4).getCell(col('source')).value))
check('반의어 셀', ws.getRow(4).getCell(col('antonyms')).value === 'keep track of time', String(ws.getRow(4).getCell(col('antonyms')).value))
check('빈 반의어는 공란', !ws.getRow(3).getCell(col('antonyms')).value)

const { shortPos } = await import('../src/lib/aiClient.js')
check('품사 축약 매핑', ['명사', '형용사', '어구', '부사'].map(shortPos).join('') === '명형구부',
  ['명사', '형용사', '어구', '부사'].map(shortPos).join(''))
check('이미 한 글자면 그대로', shortPos('동') === '동')

/* 8. 단어장 불러오기 (왕복) ----------------------------------- */
console.log('')
console.log('[8] 단어장 불러오기')
const { parseWorkbook, recoverSurface } = await import('../src/lib/importXlsx.js')
const { META_SHEET } = await import('../src/lib/exportXlsx.js')

const samplePassages = [{ id: 'p1', no: 1, label: '1', english: p1.english, korean: p1.korean }]
const reload = async (workbook) => {
  const w = new ExcelJS.Workbook()
  await w.xlsx.load(await workbook.xlsx.writeBuffer())
  return parseWorkbook(w)
}

const back = await reload(buildWorkbook(sampleRows, { title: '2026 여름 SET B', passages: samplePassages }))
check('행 개수 유지', back.rows.length === 2, `${back.rows.length}개`)
check('surface 복원', back.rows[0].surface === 'immersed', back.rows[0].surface)
check('passageNo 는 숫자', back.rows[0].passageNo === 1, JSON.stringify(back.rows[0].passageNo))
check('파생어 되읽기', JSON.stringify(back.rows[0].derivatives) ===
  JSON.stringify([{ word: 'immersion', pos: '명', meaning: '몰입' }, { word: 'immersive', pos: '형' }]),
  JSON.stringify(back.rows[0].derivatives))
check('유의어 되읽기', back.rows[0].synonyms.map((x) => x.word).join(',') === 'absorb,engross')
check('빈 반의어는 빈 배열', back.rows[0].antonyms.length === 0)
check('사용자 제목 살아남음', back.docTitle === '2026 여름 SET B', back.docTitle)
check('지문 함께 복원', back.passages.length === 1 && back.passages[0].english === p1.english)
check('완전한 파일은 경고 없음', !back.warnings.metaMissing && back.warnings.failed.length === 0,
  JSON.stringify(back.warnings))

// 제목을 비운 채 내보내면 첫 줄이 기본 이름이다. 그것은 사용자가 정한 제목이 아니다.
const noTitle = await reload(buildWorkbook(sampleRows, { title: '정상JLS 심화단어장 — 11강.docx' }))
check('기본 제목은 빈 제목으로', noTitle.docTitle === '', JSON.stringify(noTitle.docTitle))
check('지문 없으면 빈 배열', noTitle.passages.length === 0)

// _meta 가 없는 옛 파일 — 출처 문장에서 되짚는다
const oldFile = buildWorkbook(sampleRows, { title: '옛 파일' })
oldFile.removeWorksheet(oldFile.getWorksheet(META_SHEET).id)
const recovered = await reload(oldFile)
check('_meta 없음을 알린다', recovered.warnings.metaMissing)
check('출처 칸이 숫자면 지문 번호를 되찾는다', recovered.rows[0].passageNo === 1,
  JSON.stringify(recovered.rows[0].passageNo))
check('역추적으로 surface 복원', recovered.rows[0].surface === 'immersed',
  `${recovered.rows[0].surface} / 못 찾음 ${JSON.stringify(recovered.warnings.failed)}`)

const recoverCases = [
  ['develop', 'Developing countries face this.', 'Developing'],
  ['society', 'Modern societies face pressure.', 'societies'],
  ['analysis', 'These analyses were rejected.', 'analyses'],
  ['rely', 'They relied on it.', 'relied'],
  ['immerse', 'She immersed herself in it.', 'immersed'],
  ['occur', 'It occurred twice.', 'occurred'],
  ['lose track of', 'They lose track of time.', 'lose track of'],
  // 규칙으로 되돌릴 수 없는 것들 — 못 찾았다고 알리는 것이 맞다
  ['buy', 'He bought a house.', null],
  ['lose track of', 'He lost track of time.', null],
  // 잘못 묶이면 안 되는 것들
  ['rate', 'The rats multiplied.', null],
  ['rat', 'The ration was small.', null],
]
for (const [head, sentence, want] of recoverCases) {
  const got = recoverSurface(head, sentence)
  check(`역추적 ${head} / ${want === null ? '없음' : want}`, got === want, JSON.stringify(got))
}

const junk = new ExcelJS.Workbook()
junk.addWorksheet('Sheet1').addRow(['a', 'b'])
let rejected = ''
try { await reload(junk) } catch (e) { rejected = e.message }
check('남의 엑셀은 거절', rejected.includes('심화단어장'), rejected.slice(0, 34))

const wrongHeader = buildWorkbook(sampleRows, { title: 'x' })
wrongHeader.getWorksheet('심화단어장').getRow(2).getCell(2).value = '단어'
let headerMsg = ''
try { await reload(wrongHeader) } catch (e) { headerMsg = e.message }
check('열 구성이 다르면 거절', headerMsg.includes('열 구성'), headerMsg.slice(0, 22))

/* 9. 고친 엑셀 다시 불러오기 (3단계) ----------------------------- */
console.log('\n[9] 고친 엑셀 다시 불러오기')
const { isSameWork, compareRows } = await import('../src/lib/importXlsx.js')

const editRows = [
  ...sampleRows,
  {
    id: 'r3', passageNo: 1, surface: 'occurs', sentence: sents[2],
    headword: 'occur', normalizationNote: '3인칭 현재', pos: '동', meaning: '일어나다',
    derivatives: [{ word: 'occurrence', pos: '명' }], synonyms: [{ word: 'happen' }], antonyms: [],
  },
  {
    id: 'r4', passageNo: 1, surface: 'achieving', sentence: sents[3],
    headword: 'achieve', normalizationNote: '동명사', pos: '동', meaning: '이루다',
    derivatives: [], synonyms: [{ word: 'attain' }], antonyms: [],
  },
]
const exported = () => buildWorkbook(editRows, { title: '고침 점검', passages: samplePassages })
const sheetOf = (w) => w.getWorksheet('심화단어장')
const cellAt = (w, r, key) => sheetOf(w).getRow(r).getCell(col(key))
const surfaces = (parsed) => parsed.rows.map((r) => r.surface).join('|')
const diffOf = (parsed) => JSON.stringify(compareRows(editRows, parsed.rows))

const untouched = await reload(exported())
check('그대로면 차이 없음', diffOf(untouched) === '{"changed":0,"added":0,"removed":0}', diffOf(untouched))
check('같은 지문의 단어장', isSameWork(untouched.rows, samplePassages))

const otherPassages = [{ id: 'q1', no: 1, label: '1', english: passages[1].english }]
check('다른 지문이면 다른 작업', !isSameWork(untouched.rows, otherPassages))
check('지문 없는 파일도 문장으로 알아본다', isSameWork(noTitle.rows, samplePassages))

// 엑셀에서 뜻 한 칸을 고쳤다
const w1 = exported()
cellAt(w1, 5, 'meaning').value = '발생하다'
const edited = await reload(w1)
check('고친 칸을 읽는다', edited.rows[2].meaning === '발생하다', edited.rows[2].meaning)
check('고친 줄 1개', diffOf(edited) === '{"changed":1,"added":0,"removed":0}', diffOf(edited))

// 출처 칸 이름을 바꿨다 (Week10 검수: Week10-1 → W10-1) — 보이는 이름을 따르고, 어느 지문인지(passageNo)는 그대로
const w1s = buildWorkbook(editRows.map((r) => ({ ...r, passageLabel: 'Week10-1' })), { title: '출처 고침', passages: samplePassages })
cellAt(w1s, 3, 'source').value = 'W10-1'
const relabeled = await reload(w1s)
check('고친 출처 이름을 따른다', relabeled.rows[0].passageLabel === 'W10-1' && relabeled.rows[0].passageNo === 1,
  JSON.stringify([relabeled.rows[0].passageLabel, relabeled.rows[0].passageNo]))

// 첫 줄을 지우고 번호를 1부터 다시 매겼다 — 번호 1 의 _meta 는 지운 줄(immersed)의 것이고,
// 그 surface 는 새 1번 줄의 문장에도 들어 있다. 번호만 믿으면 정답이 immersed 로 바뀐다.
const w2 = exported()
sheetOf(w2).spliceRows(3, 1)
for (let k = 0; k < 3; k += 1) cellAt(w2, 3 + k, 'no').value = k + 1
const renumbered = await reload(w2)
check('번호를 다시 매겨도 형태가 제자리', surfaces(renumbered) === 'lose track of time|occurs|achieving',
  surfaces(renumbered))
check('번호를 다시 매겨도 id 가 제자리', renumbered.rows.map((r) => r.id).join(',') === 'r2,r3,r4',
  renumbered.rows.map((r) => r.id).join(','))
check('지운 줄 1개', diffOf(renumbered) === '{"changed":0,"added":0,"removed":1}', diffOf(renumbered))
check('짝 못 찾은 줄 없음', renumbered.warnings.unmatched.length === 0, JSON.stringify(renumbered.warnings.unmatched))

// 같은 문장에서 고른 두 줄의 번호를 맞바꿨다 — 표제어로 가려야 한다 (immerse ↔ immersed 는 묵음 e)
const w3 = exported()
cellAt(w3, 3, 'no').value = 2
cellAt(w3, 4, 'no').value = 1
const swapped = await reload(w3)
check('같은 문장의 두 줄도 표제어로 가려 잇는다',
  surfaces(swapped) === 'immersed|lose track of time|occurs|achieving', surfaces(swapped))

// 다른 문장으로 새 줄을 끼워 넣고 번호는 윗줄 것을 베꼈다
const w4 = exported()
sheetOf(w4).spliceRows(5, 0, ['2', 'urbanization', '명', '도시화', '', 'city growth', '', '2', passages[1].english.split('. ')[0] + '.'])
const inserted = await reload(w4)
check('새 줄은 다른 줄의 형태를 가져가지 않는다', inserted.rows[2].surface === 'Urbanization', inserted.rows[2].surface)
check('새 줄은 새 id', !editRows.some((r) => r.id === inserted.rows[2].id), inserted.rows[2].id)
check('윗줄은 제 형태 그대로', inserted.rows[1].surface === 'lose track of time', inserted.rows[1].surface)
check('새 줄 1개', diffOf(inserted) === '{"changed":0,"added":1,"removed":0}', diffOf(inserted))
check('새 줄을 알린다', inserted.warnings.unmatched.join(',') === 'urbanization', JSON.stringify(inserted.warnings.unmatched))
check('새 줄이 있어도 같은 작업', isSameWork(inserted.rows, samplePassages))

/* 10. 구글 링크 해석 ------------------------------------------- */
console.log('\n[10] 구글 링크 해석')
const DOC_ID = '1AbCdEfGhIjKlMnOpQrStUvWxYz0123456789abcdEF'
const FILE_ID = '1AbCdEfGhIjKlMnOpQrStUvWxYz0123456'
const linkOf = (url) => JSON.stringify(parseGoogleLink(url))
const docLink = JSON.stringify({ kind: 'doc', id: DOC_ID })
const fileLink = JSON.stringify({ kind: 'file', id: FILE_ID })

check('구글 문서 편집 링크', linkOf(`https://docs.google.com/document/d/${DOC_ID}/edit?usp=sharing`) === docLink)
check('구글 문서 — 계정 번호 붙은 링크', linkOf(`https://docs.google.com/document/u/1/d/${DOC_ID}/edit`) === docLink)
check('구글 문서 — 앞뒤 공백', linkOf(`  https://docs.google.com/document/d/${DOC_ID}  `) === docLink)
check('드라이브 파일 보기 링크', linkOf(`https://drive.google.com/file/d/${FILE_ID}/view?usp=sharing`) === fileLink)
check('드라이브 open?id=', linkOf(`https://drive.google.com/open?id=${FILE_ID}`) === fileLink)
check('드라이브 uc?id=', linkOf(`https://drive.google.com/uc?id=${FILE_ID}&export=download`) === fileLink)
// 단어장 — 드라이브에 올린 .xlsx 의 "링크 복사" 도, 구글 시트도 이 모양이다
const sheetLink = JSON.stringify({ kind: 'sheet', id: DOC_ID })
check('구글 시트 편집 링크', linkOf(`https://docs.google.com/spreadsheets/d/${DOC_ID}/edit?usp=sharing`) === sheetLink)
check('드라이브에 올린 xlsx 의 링크 (rtpof)',
  linkOf(`https://docs.google.com/spreadsheets/d/${DOC_ID}/edit?usp=drive_link&ouid=1&rtpof=true&sd=true`) === sheetLink)
check('구글 시트 — 계정 번호 · 탭 번호', linkOf(`https://docs.google.com/spreadsheets/u/0/d/${DOC_ID}/edit#gid=0`) === sheetLink)
check('슬라이드는 거절', parseGoogleLink(`https://docs.google.com/presentation/d/${DOC_ID}/edit`) === null)
check("'웹에 게시' 링크는 거절", parseGoogleLink('https://docs.google.com/document/d/e/2PACX-1vT/pub') === null)
check("시트의 '웹에 게시' 링크도 거절", parseGoogleLink('https://docs.google.com/spreadsheets/d/e/2PACX-1vT/pubhtml') === null)
check('남의 주소는 거절', parseGoogleLink(`https://example.com/document/d/${DOC_ID}`) === null)
check('id 에 섞인 이상한 문자는 거절', parseGoogleLink('https://drive.google.com/open?id=abc/../../etc') === null)
check('주소가 아니면 거절', parseGoogleLink('그냥 글자') === null)

check('한글 파일 이름 (filename*)',
  fileNameFrom(`attachment; filename="____.docx"; filename*=UTF-8''${encodeURIComponent('11강 지문.docx')}`) === '11강 지문.docx')
check('filename= 만 있을 때', fileNameFrom('attachment; filename="passages.txt"') === 'passages.txt')
check('이름이 없으면 빈 문자열', fileNameFrom('') === '')
check('확장자 없는 이름은 형식에서 붙인다', fileNameFor('file', 'attachment; filename="지문"', 'text/plain; charset=utf-8') === '지문.txt')
check('이름 없는 구글 문서', fileNameFor('doc', '', 'application/vnd.openxmlformats-officedocument.wordprocessingml.document') === '구글 문서.docx')
check('확장자 있으면 그대로', fileNameFor('file', 'attachment; filename="a.PDF"', 'application/octet-stream') === 'a.PDF')

// 받아 볼 주소 — 시트 주소는 올린 xlsx 일 수도 구글 시트일 수도 있어 원본을 먼저, 안 되면 내보내기를 받아 본다
const XLSX_TYPE = 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet'
const urlsOf = (kind) => downloadUrls({ kind, id: FILE_ID })
check('시트 주소는 원본 먼저, 다음에 xlsx 내보내기',
  urlsOf('sheet').length === 2 &&
    urlsOf('sheet')[0] === `https://drive.google.com/uc?export=download&id=${FILE_ID}` &&
    urlsOf('sheet')[1] === `https://docs.google.com/spreadsheets/d/${FILE_ID}/export?format=xlsx`,
  urlsOf('sheet').join(' → '))
check('구글 문서는 docx 내보내기 하나', urlsOf('doc').join() === `https://docs.google.com/document/d/${FILE_ID}/export?format=docx`)
check('드라이브 파일은 원본 하나', urlsOf('file').join() === urlsOf('sheet')[0])
check('단어장 이름은 그대로', fileNameFor('sheet', 'attachment; filename="Week05 단어장.xlsx"', XLSX_TYPE) === 'Week05 단어장.xlsx')
check('확장자 없는 단어장 이름은 형식에서 붙인다', fileNameFor('file', 'attachment; filename="단어장"', XLSX_TYPE) === '단어장.xlsx')
check('이름 없는 구글 시트', fileNameFor('sheet', '', XLSX_TYPE) === '구글 시트.xlsx')

/* 11. 시험지 배정 시드 ------------------------------------------ */
console.log('\n[11] 시험지 배정 시드')
// 굴절 열쇠가 서로 겹치지 않도록 k 로 끝나는 만든 낱말을 쓴다 (zoraak, zorabk …)
const stemOf = (i) => `zor${String.fromCharCode(97 + (i % 26))}${String.fromCharCode(97 + Math.floor(i / 26))}k`
const VERB_FORMS = [(h) => h, (h) => `${h}s`, (h) => `${h}ing`, (h) => `${h}ed`, (h) => `${h}t`]
const quizRows = Array.from({ length: 70 }, (_, i) => {
  const kind = i % 7
  const stem = stemOf(i)
  const pos = ['동', '동', '형', '부', '명', '구', '명'][kind]
  const headword = pos === '구' ? `${stem} up` : stem
  const surface = pos === '동' ? VERB_FORMS[i % 5](stem) : headword
  return {
    id: `r${i}`,
    headword,
    surface,
    pos,
    meaning: `뜻${i}`,
    sentence: `They saw ${surface} there.`,
    passageNo: 1,
    derivatives: i % 2 === 0 ? [{ word: `${stem}ness`, pos: '명' }] : [],
    synonyms: i % 3 === 0 ? [{ word: 'alpha' }, { word: 'beta' }] : i % 3 === 1 ? [{ word: 'gamma' }] : [],
    antonyms: i % 4 === 0 ? [{ word: 'delta', confidence: 4 }] : [],
  }
})
const idsOf = (a) =>
  JSON.stringify(Object.fromEntries(Object.entries(a.parts).map(([k, v]) => [k, (k === 'III' ? v.all : v).map((r) => r.id)])))
const picked = (a) => Object.entries(a.parts).flatMap(([k, v]) => (k === 'III' ? v.all : v))

const plain = allocate(quizRows)
check('시드가 없으면 단어장 순서 그대로', idsOf(plain) === idsOf(allocate(quizRows, {})) && idsOf(plain) === idsOf(allocate(quizRows, { seed: undefined })))
check('같은 시드는 같은 배정', idsOf(allocate(quizRows, { seed: 7 })) === idsOf(allocate(quizRows, { seed: 7 })))
check('다른 시드는 다른 배정', idsOf(allocate(quizRows, { seed: 1 })) !== idsOf(allocate(quizRows, { seed: 2 })))
check('시드를 줘도 단어장 통계는 같다', JSON.stringify(allocate(quizRows, { seed: 3 }).stats) === JSON.stringify(plain.stats))

for (const seed of [11, 22, 33]) {
  const a = allocate(quizRows, { seed })
  const all = picked(a)
  check(`시드 ${seed} — 모든 PART 를 채움`, a.ok, JSON.stringify(a.shortages))
  check(`시드 ${seed} — 한 번 쓴 말은 다시 안 씀`, new Set(all.map((r) => r.headword)).size === all.length, `${all.length}개`)
  check(`시드 ${seed} — PART 조건 유지`,
    a.parts.IV.every((r) => r.pos === '동') &&
      a.parts.II.every((r) => r.pos === '형' || r.pos === '부') &&
      a.parts.V.every((r) => r.synonyms.length >= 2) &&
      a.parts.VI.every((r) => r.pos !== '구'))
  check(`시드 ${seed} — PART IV 형태가 모두 다름`,
    new Set(a.parts.IV.map((r) => verbForm(r.surface, r.headword))).size === 5,
    a.parts.IV.map((r) => verbForm(r.surface, r.headword)).join(','))
}

// 시험지는 언제나 섞은 뒤 뽑는다 (allocateShuffled). 섞지 않으면 문항이 단어장 앞쪽에서만 나온다
const backHalf = (a) => picked(a).filter((r) => Number(r.id.slice(1)) >= quizRows.length / 2).length
// PART I 은 뜻이 하나로 좁혀지는 말을 먼저 찾느라 뒤쪽까지 가므로(아래 [25]) 나머지 다섯 PART 로 본다
const backHalfExceptI = (a) =>
  Object.entries(a.parts).filter(([k]) => k !== 'I').flatMap(([k, v]) => (k === 'III' ? v.all : v)).filter((r) => Number(r.id.slice(1)) >= quizRows.length / 2).length
check('섞지 않으면 PART I 밖의 25문항이 모두 단어장 앞 절반에서 나온다', backHalfExceptI(plain) === 0, `뒤 절반 ${backHalfExceptI(plain)}개`)
const drawn = allocateShuffled(quizRows)
check('allocateShuffled — 시드를 뽑아 돌려준다', Number.isInteger(drawn.seed) && drawn.seed >= 0 && drawn.seed < 2 ** 31, String(drawn.seed))
check('allocateShuffled — 그 시드로 같은 배정이 다시 나온다', idsOf(drawn) === idsOf(allocate(quizRows, { seed: drawn.seed })))
check('allocateShuffled — 모든 PART 를 채움', drawn.ok, JSON.stringify(drawn.shortages))
for (const r of [0, 0.25, 0.5, 0.75, 0.9999999]) {
  const a = allocateShuffled(quizRows, () => r)
  check(`allocateShuffled — 난수 ${r} 에도 섞는다 (단어장 뒤 절반에서도 뽑음)`,
    idsOf(a) !== idsOf(plain) && backHalf(a) >= 8, `시드 ${a.seed} · 뒤 절반 ${backHalf(a)}개`)
}

/* 12. 바뀐 표제어만 생성 ------------------------------------------------ */
console.log('\n[12] 바뀐 표제어만 생성 — 계획 · 엮기 · 반의어 비율')
const { planRegeneration, mergeRows } = await import('../src/lib/regenPlan.js')
const { enforceAntonymRatio } = await import('../src/lib/aiClient.js')

const sel = (id, surface, sentence = `S ${surface}.`, passageNo = 1) => ({ id, surface, sentence, passageNo })
const madeRow = (s, extra = {}) => ({
  id: s.id, passageNo: s.passageNo, surface: s.surface, sentence: s.sentence, headword: s.surface,
  derivatives: [], synonyms: [], antonyms: [], missing: false, ...extra,
})
const [sa, sb, sc, sd] = [sel('a', 'alpha'), sel('b', 'beta'), sel('c', 'gamma'), sel('d', 'delta')]
const oldRows = [
  madeRow(sa, { synonyms: [{ word: '손으로 고침' }] }),
  madeRow(sb),
  madeRow(sc, { missing: true }),
  madeRow(sd),
]
// beta 를 빼고, epsilon 을 새로 고르고, delta 는 뺐다가 다시 골라 id 가 바뀌었다
const se = sel('e', 'epsilon')
const sd2 = { ...sd, id: 'd2' }
const now = [sa, sc, sd2, se]
const plan = planRegeneration(now, oldRows)
check('새로 만들 것 = 새 선택 + 빠졌던 줄', plan.toGenerate.map((s) => s.id).join(',') === 'c,e', plan.toGenerate.map((s) => s.id).join(','))
check('셈 — 새 1 · 다시 1 · 남김 2', plan.added === 1 && plan.retry === 1 && plan.kept === 2, JSON.stringify([plan.added, plan.retry, plan.kept]))
check('뺀 줄은 지울 목록에', plan.removed.map((r) => r.id).join(',') === 'b', plan.removed.map((r) => r.id).join(','))
check('다시 고른 낱말은 같은 표현·문장의 줄을 이어 쓴다', plan.entries[2].row?.id === 'd' && !plan.entries[2].regenerate)

const fresh = [madeRow(sc, { headword: 'gamma-new' }), madeRow(se, { headword: 'epsilon-new' })]
const merged = mergeRows(plan, fresh)
check('엮은 표는 선택 순서', merged.map((r) => r.id).join(',') === 'a,c,d2,e', merged.map((r) => r.id).join(','))
check('남긴 줄의 손댄 내용은 그대로', merged[0].synonyms[0]?.word === '손으로 고침')
check('다시 만든 줄은 새 결과', merged[1].headword === 'gamma-new' && merged[3].headword === 'epsilon-new')
check('이어 쓴 줄은 지금 선택 id 를 받는다', merged[2].id === 'd2' && merged[2].headword === 'delta')

const unchanged = planRegeneration(oldRows.filter((r) => !r.missing).map((r) => sel(r.id, r.surface)), oldRows.filter((r) => !r.missing))
check('바뀐 것이 없으면 changed=false', !unchanged.changed && unchanged.toGenerate.length === 0)
check('id 를 가로채지 않는다 — 같은 표현 두 번', (() => {
  const twin1 = sel('t1', 'same', 'Same sentence.')
  const twin2 = sel('t2', 'same', 'Same sentence.')
  const p = planRegeneration([twin1, twin2], [madeRow(twin2)])
  return p.entries[1].row?.id === 't2' && p.entries[0].regenerate
})())

// 반의어 비율 — 남긴 줄은 세기만 하고 새 줄에서만 덜어낸다
const ant = (id, conf) => ({ id, headword: id, antonyms: [{ word: 'x', confidence: conf }] })
const noAnt = (id) => ({ id, headword: id, antonyms: [] })
// 남긴 줄 8개 중 3개에 반의어 — 새 줄 1개를 더해도 4/9 로 상한(50%) 안이다
const keepRows = [ant('k1', 1), ant('k2', 1), ant('k3', 1), noAnt('k4'), noAnt('k5'), noAnt('k6'), noAnt('k7'), noAnt('k8')]
const one = enforceAntonymRatio([ant('n1', 0.9)], keepRows)
check('새 줄 1개라도 표 전체 비율 안이면 반의어를 남긴다', one.rows[0].antonyms.length === 1 && one.stats.total === 9, JSON.stringify(one.stats))
// 남긴 줄 6개(반의어 3) + 새 줄 2개(둘 다 반의어) = 5/8 → 상한 4 를 1 넘는다
const over = enforceAntonymRatio([ant('n1', 0.9), ant('n2', 0.4)], keepRows.slice(0, 6))
check('넘치면 새 줄에서 확신 낮은 것부터', over.rows.find((r) => r.id === 'n2').antonyms.length === 0 && over.rows.find((r) => r.id === 'n1').antonyms.length === 1, JSON.stringify(over.stats))
const stuck = enforceAntonymRatio([ant('n1', 0.9)], [ant('k1', 1), ant('k2', 1), noAnt('k3')])
check('남긴 줄은 넘쳐도 건드리지 않는다', stuck.rows[0].antonyms.length === 0 && stuck.stats.removed === 1, JSON.stringify(stuck.stats))
const solo = enforceAntonymRatio([ant('n1', 0.9), noAnt('n2')])
check('keep 없이 부르면 예전과 같다', solo.stats.total === 2 && solo.rows[0].antonyms.length === 1, JSON.stringify(solo.stats))

/* 13. 시험지 머리 ---------------------------------------------- */
console.log('\n[13] 시험지 머리 — 연도 · 제목 · 반 · 주차')
const { testHeadParts } = await import('../src/lib/exportDocx.js')
const headOf = (title, head) => {
  const { lead, week } = testHeadParts(title, head)
  return JSON.stringify({ lead, week })
}
check('빈 칸은 손으로 쓸 빈칸으로', headOf('', {}) === JSON.stringify({ lead: '202__ 정상JLS 심화단어장 _____반', week: 'Week #' }), headOf('', {}))
check('채운 칸은 그 값으로', headOf('겨울학기', { year: '2026', klass: '3', week: '5' }) === JSON.stringify({ lead: '2026 겨울학기 3반', week: 'Week 05' }))
check('3반 · 5주차 · 2026년 처럼 붙여 써도 겹치지 않음',
  headOf('겨울학기', { year: '2026년', klass: '3반', week: '5주차' }) === JSON.stringify({ lead: '2026 겨울학기 3반', week: 'Week 05' }),
  headOf('겨울학기', { year: '2026년', klass: '3반', week: '5주차' }))
check('Week 5 · week5 도 Week 05', testHeadParts('t', { week: 'Week 5' }).week === 'Week 05' && testHeadParts('t', { week: 'week5' }).week === 'Week 05')
check('앞뒤 공백 · 공백뿐인 칸', headOf('  t  ', { year: ' ', klass: ' A ' }) === JSON.stringify({ lead: '202__ t A반', week: 'Week #' }), headOf('  t  ', { year: ' ', klass: ' A ' }))
// Week 07~09 검수: 제목에 연도 · 주차가 있으면 "2026 2027 겨울학기 … WEEK 09 _____반  Week #" 로 두 번 찍혔다
check('제목의 연도 · 주차를 머리 칸으로 옮긴다',
  headOf('2027 겨울학기 [실력반] WEEK 09', { year: '2026' }) === JSON.stringify({ lead: '2027 겨울학기 [실력반]', week: 'Week 09' }),
  headOf('2027 겨울학기 [실력반] WEEK 09', { year: '2026' }))
check('제목에서 가져온 칸을 알린다', JSON.stringify(testHeadParts('2027 겨울학기 Week 9', {}).fromTitle) === JSON.stringify({ year: '2027', week: 'Week 09' }))
check('9주차 · 2027년 도 읽는다', headOf('2027년 겨울학기 9주차', {}) === JSON.stringify({ lead: '2027 겨울학기 _____반', week: 'Week 09' }), headOf('2027년 겨울학기 9주차', {}))
check('제목 가운데 숫자는 건드리지 않는다', headOf('수능 2000제', { year: '2026' }) === JSON.stringify({ lead: '2026 수능 2000제 _____반', week: 'Week #' }), headOf('수능 2000제', { year: '2026' }))

/* 14. 불러올 단어장을 지금 작업과 견주기 --------------------------- */
console.log('\n[14] 불러올 단어장 견주기 — week7 작업에 week6 단어장')
const { compareWork } = await import('../src/lib/importXlsx.js')
// week7: 지금 지문(p1)과 거기서 고른 표제어 / week6: 다른 지문의 문장과 표제어
const week7 = {
  docTitle: 'Week7',
  passages: samplePassages,
  selections: sampleRows.map((r) => ({ surface: r.surface })),
  rows: [],
}
const week6Rows = [
  { headword: 'erode', sentence: 'Coastal cliffs erode slowly over centuries.' },
  { headword: 'immerse', sentence: 'Divers immerse themselves in cold water.' },
  { headword: 'scarce', sentence: 'Fresh water is scarce in the desert.' },
]
const other = compareWork(week7, { docTitle: 'Week6', rows: week6Rows })
check('다른 지문이면 다른 작업', other.hasWork && !other.sameWork, JSON.stringify(other))
check('지금 작업 숫자', other.current.title === 'Week7' && other.current.selections === 2 && other.current.passages === 1, JSON.stringify(other.current))
check('출처 문장은 지금 지문에 0개', other.sentenceHits === 0)
check('겹치는 표제어 — 선택한 immersed 와 파일의 immerse 는 같은 말', other.sharedHeadwords === 1, String(other.sharedHeadwords))
const same = compareWork(week7, { docTitle: 'Week7', rows: sampleRows })
check('같은 지문의 단어장이면 같은 작업', same.sameWork && same.sentenceHits === sampleRows.length, JSON.stringify(same))
check('지금 작업이 비었으면 견줄 것이 없다', !compareWork({ rows: [], selections: [], passages: [] }, { rows: week6Rows }).hasWork)
check('표가 있으면 표의 표제어로 견준다',
  compareWork({ ...week7, rows: [{ headword: 'scarce', sentence: 'x' }] }, { rows: week6Rows }).sharedHeadwords === 1)

/* 15. AI 작업 방식 · 모자란 PART 처방 ------------------------------- */
console.log('\n[15] AI 작업 방식 묶음 · 모자란 PART 처방')
const { PRESETS, presetOf, aiLabel, upgradePresetEffort, DEFAULT_MODEL: DM, DEFAULT_EFFORT: DE } = await import('../src/lib/models.js')
check('기본값은 "보통"', presetOf(DM, DE)?.id === 'normal')
const presetCombo = (id) => PRESETS.filter((p) => p.id === id).map((p) => `${p.model}/${p.effort}`).join()
check('빠르게 Sonnet 5.5 · medium', presetCombo('fast') === 'claude-sonnet-5-5/medium', presetCombo('fast'))
check('보통 Opus 5.5 · high', presetCombo('normal') === 'claude-opus-5-5/high', presetCombo('normal'))
check('꼼꼼하게 Opus 5.5 · xhigh', presetCombo('careful') === 'claude-opus-5-5/xhigh', presetCombo('careful'))
// 예전 묶음으로 저장된 값은 같은 이름의 지금 묶음으로 옮긴다
check('옛 빠르게(low) → medium', upgradePresetEffort('claude-sonnet-5-5', 'low') === 'medium')
check('옛 보통(medium) → high', upgradePresetEffort('claude-opus-5-5', 'medium') === 'high')
check('옛 꼼꼼하게(high) → xhigh', upgradePresetEffort('claude-opus-5-5', 'high') === 'xhigh')
check('직접 고른 조합은 그대로',
  upgradePresetEffort('claude-opus-5-5', 'max') === 'max' && upgradePresetEffort('claude-opus-5-5', 'low') === 'low' &&
    upgradePresetEffort('claude-sonnet-5-5', 'high') === 'high')
check('묶음마다 서로 다른 조합', new Set(PRESETS.map((p) => `${p.model}/${p.effort}`)).size === PRESETS.length)
check('묶음에 없는 조합은 null · 이름은 모델 · effort', presetOf('claude-opus-5-5', 'max') === null && aiLabel('claude-opus-5-5', 'max') === 'Opus 5.5 · max',
  aiLabel('claude-opus-5-5', 'max'))

const { shortageAdvice } = await import('../src/lib/quizAllocate.js')
const baseStats = { usable: 40, required: 35, verbs: 8, adjAdv: 8, withDerivatives: 5, withSynonyms: 9, withSynonyms2: 8, withAntonyms: 5 }
const third = { derivative: { got: 2, need: 2 }, synonym: { got: 1, need: 1 }, antonym: { got: 2, need: 2 } }
const adv = (part, stats = baseStats, detail = third, got = 0) => shortageAdvice({ part, got, need: 5 }, stats, detail)
check('IV — 동사가 모자라면 더 고르기', adv('IV', { ...baseStats, verbs: 2 }).fix === 'more' && adv('IV', { ...baseStats, verbs: 2 }).text.includes('3개 더'),
  adv('IV', { ...baseStats, verbs: 2 }).text)
check('IV — 동사는 충분하면 배정 다시', adv('IV').fix === 'shuffle')
check('III — 반의어 칸이 비었으면 표에서 채우기',
  adv('III', { ...baseStats, withAntonyms: 0 }, { ...third, antonym: { got: 0, need: 2 } }).fix === 'fill' &&
    adv('III', { ...baseStats, withAntonyms: 0 }, { ...third, antonym: { got: 0, need: 2 } }).text.startsWith('반의어가 달린 말 2개'),
  adv('III', { ...baseStats, withAntonyms: 0 }, { ...third, antonym: { got: 0, need: 2 } }).text)
check('V — 유의어 2개짜리가 모자라면 표에서 채우기', adv('V', { ...baseStats, withSynonyms2: 3 }).fix === 'fill')
check('II — 형용사 · 부사가 모자라면 더 고르기', adv('II', { ...baseStats, adjAdv: 1 }).fix === 'more')
check('I — 표제어 수 자체가 모자라면 더 고르기', adv('I', { ...baseStats, usable: 20 }, third, 3).fix === 'more' && adv('I', { ...baseStats, usable: 20 }, third, 3).text.includes('3개뿐'))
check('VI — 수는 충분하면 배정 다시', adv('VI').fix === 'shuffle')

/* 16. 3단계 표 칸 폭 -------------------------------------------- */
console.log('\n[16] 3단계 표 칸 폭 — 글을 재서 정하고, 좁으면 꺾여도 되는 칸만 줄인다')
const { columnWidths, COLUMNS: TABLE_COLUMNS } = await import('../src/lib/columnWidths.js')
const fakeMeasure = (text) => text.length * 8 // 글자 수에 비례하는 가짜 폭
const colRow = (extra = {}) => ({
  headword: 'lose track of time', surface: 'lose track of time', pos: '구', meaning: '시간 가는 줄 모르다',
  derivatives: [{ word: 'interdisciplinarity', pos: '명', meaning: '학제간 연구' }],
  synonyms: [{ word: 'comprehensively reconsider' }, { word: 'reshape' }], antonyms: [{ word: 'straightforwardly' }], ...extra,
})
const wide = columnWidths([colRow()], fakeMeasure)
// 표제어 18자 × 8 = 144 + 여백 46 = 190
check('표제어는 한 줄에 들어갈 폭', wide.widths.headword === 190, String(wide.widths.headword))
check('품사 · 번호는 고정 폭, 짧은 출처는 최소 폭', wide.widths.pos === 58 && wide.widths.num === 46 && wide.widths.source === 58)
// 지문 번호가 `Week9-10` 처럼 길면 출처 칸이 넓어져 문장 칸을 덮지 않는다 (Week 09 화면에서 겹쳐 보였다)
check('긴 지문 번호는 출처 칸을 넓힌다', columnWidths([colRow({ passageLabel: 'Week9-10' })], fakeMeasure).widths.source > 58)
check('출처 문장 칸은 폭을 정하지 않는다(남는 폭)', !('sentence' in wide.widths))
check('긴 글은 상한에서 멈춘다', wide.widths.synonyms === TABLE_COLUMNS.find((c) => c.key === 'synonyms').max, String(wide.widths.synonyms))

const tight = columnWidths([colRow()], fakeMeasure, 1100)
check('좁아도 표제어는 줄이지 않는다', tight.widths.headword === wide.widths.headword)
// interdisciplinarity 19자 × 8 + 46 = 198 — 파생어 칸은 이보다 좁아지지 않는다
check('줄여도 가장 긴 낱말 하나는 한 줄에', tight.widths.derivatives >= 198 && tight.widths.synonyms >= 'comprehensively'.length * 8 + 46,
  JSON.stringify(tight.widths))
check('꺾여도 되는 칸이 줄어 화면에 맞춘다', tight.minTable <= 1100 || tight.widths.meaning === 110, `${tight.minTable}`)

const cramped = columnWidths([colRow()], fakeMeasure, 900)
check('그래도 넘치면 출처 문장이 200까지 준다', cramped.minTable === Object.values(cramped.widths).reduce((a, b) => a + b, 0) + 200,
  `${cramped.minTable}`)
const empty = columnWidths([], fakeMeasure)
check('줄이 없으면 칸마다 최소 폭', empty.widths.headword === 120 && empty.widths.meaning === 110)
check('원형 메모까지 한 줄에 — 메모가 더 길면 표제어 칸이 넓어진다',
  columnWidths([colRow({ headword: 'bring', surface: 'brought about', normalizationNote: '완료형 과거분사' })], fakeMeasure).widths.headword ===
    Math.round('brought about → 완료형 과거분사'.length * 8 + 46))

/* 17. 생성 결과 점검 규칙 (Week 08 검수 기준) ---------------------- */
console.log('\n[17] 생성 결과 점검 — 파생어 규칙 · 다른 표제어와 겹침 · 지문 기호 · 프롬프트')
const { derivativeProblem } = await import('../src/lib/aiClient.js')
const dp = (head, word, pos = '형') => derivativeProblem({ word, pos }, head)
// Week 08 검수에서 지적한 다섯 개
check('분사형 — bias → biased', dp('bias', 'biased') === '분사형')
check('분사형 — gratification → gratifying', dp('gratification', 'gratifying') === '분사형')
check('접두사를 뗀 말 — unbearably → bear', dp('unbearably', 'bear', '동') === '접두사를 뗀 말')
check('접두사를 뗀 말 — invariably → vary', dp('invariably', 'vary', '동') === '접두사를 뗀 말')
check('접두사를 뗀 말 — precaution → caution', dp('precaution', 'caution', '명') === '접두사를 뗀 말')
// Week 08 검수가 굳은 형용사 gratifying 도 분사형으로 뺐다. 같은 기준을 따르면 interesting 도 빠진다
check('굳은 -ing 형용사도 분사형 — interest → interesting', dp('interest', 'interesting') === '분사형')
// 잡으면 안 되는 것
const keepOk = [
  ['success', 'succeed', '동'], ['excess', 'exceed', '동'], ['understand', 'understanding', '명'],
  ['deep', 'depth', '명'], ['die', 'death', '명'], ['relevant', 'irrelevant', '형'],
  ['unbearably', 'unbearable', '형'], ['precaution', 'precautionary', '형'], ['image', 'imagine', '동'],
  ['decide', 'decision', '명'], ['react', 'reaction', '명'], ['pronounce', 'pronunciation', '명'],
]
const wronglyCaught = keepOk.filter(([h, w, pos]) => dp(h, w, pos))
check('좋은 파생어는 잡지 않는다 (succeed · understanding · depth · death · irrelevant …)', wronglyCaught.length === 0,
  JSON.stringify(wronglyCaught))

const { headwordOverlaps } = await import('../src/lib/duplicates.js')
const ovRows = [
  { id: 'a', headword: 'accentuate', synonyms: [{ word: 'emphasize' }], antonyms: [{ word: 'diminish' }] },
  { id: 'b', headword: 'diminished', synonyms: [{ word: 'reduced' }, { word: 'blunted' }], antonyms: [] },
  { id: 'c', headword: 'blunted', synonyms: [{ word: 'dulled' }], antonyms: [] },
]
const ov = headwordOverlaps(ovRows)
check('유의어가 다른 표제어 — diminished 의 blunted = 3번', ov.get('b')?.[0]?.otherNo === 3 && ov.get('b')[0].kind === '유의어')
check('반의어가 다른 표제어(굴절형) — diminish = 2번 diminished', ov.get('a')?.[0]?.otherNo === 2 && ov.get('a')[0].kind === '반의어')
check('겹치지 않는 줄은 없다', !ov.has('c'))

const { stripInsertionMarks } = await import('../src/lib/passages.js')
check('지문의 동그라미 글자 — transport ⓐ them', stripInsertionMarks('Proteins transport ⓐ them.') === 'Proteins transport them.')
check('지문의 동그라미 대문자 · 한글', stripInsertionMarks('It was Ⓑ clear and ㉠ simple.') === 'It was clear and simple.')

const { buildEnrichPrompt } = await import('../server/prompts.js')
const promptItem = [{ id: 'x', surface: 'biased', passageNo: 1, sentence: 'A biased view.' }]
const withOthers = buildEnrichPrompt({ items: promptItem, others: ['blunted', 'diminished'] })
check('다른 표제어 목록이 프롬프트에 실린다', withOthers.includes('## 7)') && withOthers.includes('blunted, diminished'))
check('목록이 없으면 그 절도 없다', !buildEnrichPrompt({ items: promptItem }).includes('## 7)'))
check('유의어는 고3 수준까지 · 되도록 2개', withOthers.includes('되도록 2개') && withOthers.includes('고3'))
// 파생어는 "기본 1개" 로 줄였다가 너무 적다는 말에 되돌렸다 — 흔한 가족 말이 둘이면 2개 (speculate · speculative)
check('파생어 — 흔한 말이 2개 있으면 2개', withOthers.includes('2개 있으면 2개를 단다') && !withOthers.includes('기본은 1개'))

/* 18. 시험지 검수 반영 (Week 09) ----------------------------------- */
console.log('\n[18] 시험지 검수 반영 — 요약문 빼기 · 선택지 난이도 · 이야기 틀 · 힌트')
const { questionBlanks, hasQuestionBlank, stripParagraphLabel, splitPassages: splitP, isSummarySentence, dropSummarySentences } =
  await import('../src/lib/passages.js')
const summary = 'The study above shows (A) conversation with companions intensifies emotional response, suggesting that absence of alone time may (B) personal growth.'
check('요약문 빈칸 (A) · (B) 를 찾는다', questionBlanks(summary).join() === '(A),(B)', questionBlanks(summary).join())
check('밑줄로 감싼 ____(A)____ 도 (A) 하나', questionBlanks('was more ____(A)____ in those').join() === '(A)')
check('어법 고르기 [was / were] 도 빈칸', hasQuestionBlank('The data [was / were] collected.'))
check('보통 문장은 빈칸 아님', !hasQuestionBlank('Type A blood is common (see Table 2).'))
check('순서 배열 단락 이름표는 걷는다', stripParagraphLabel('(C) When large carnivores are lurking.') === 'When large carnivores are lurking.')
check('요약문 빈칸은 이름표가 아니다', stripParagraphLabel('(A) conversation with') === '(A) conversation with')

check('(A) · (B) 가 둘 든 한 문장은 요약문', isSummarySentence(summary) && isSummarySentence('was more ____(A)____ in those who were ____(B)____ of it.'))
check('연결어 빈칸 (A) 하나뿐인 본문 문장은 요약문이 아니다', !isSummarySentence('(A), the results showed a clear pattern.') && !isSummarySentence('In short (A) they won.'))

const summaryDoc = [
  '1. 다음 글의 내용을 한 문장으로 요약하고자 한다. 빈칸 (A), (B)에 들어갈 말로 가장 적절한 것은?',
  'People who are never alone find it harder to learn. They miss the chance to reflect on themselves.',
  summary,
  '(A)\t\t(B)',
  '①\tavoiding\t……\tinhibit',
  '②\trecalling\t……\trestrain',
  '2. 다음 글의 순서로 가장 적절한 것은?',
  'Cities change all the time. Planners cannot freeze them.',
  '(A) So, living in groups offered advantages over other groups.',
  '(B) This is best seen in markets.',
].join('\n')
const sp = splitP(summaryDoc).passages
// 사용자 결정 (Week 09 검수 뒤) — 요약문 문장은 지문에 넣지 않는다. 요약문에만 나온 말은 표제어 후보에도 오르지 않는다
check('요약문 문장은 지문에 넣지 않는다', !/study above|intensifies/.test(sp[0]?.english || '') && /reflect on themselves\.$/.test(sp[0]?.english || ''), sp[0]?.english)
check('보기 · "(A) (B)" 줄도 본문에 없다', !/avoiding|\(A\)\s*\(B\)/.test(sp[0]?.english || ''), sp[0]?.english)
check('순서 배열 이름표는 본문에서 걷힌다', !/\([AB]\) /.test(sp[1]?.english || '') && /So, living/.test(sp[1]?.english || ''), sp[1]?.english)
check('옛 지문(엑셀 숨김 시트)의 요약문도 뺀다', dropSummarySentences(`Body one. Body two. ${summary}`) === 'Body one. Body two.')
check('요약문이 없으면 지문을 그대로 둔다', dropSummarySentences('Body one.  Body two.') === 'Body one.  Body two.')

const { renderPartIVItem: renderIV } = await import('../src/lib/quizBuild.js')
const ivPassage = { no: 9, english: `People who are never alone find it harder to learn. They miss the chance to reflect on themselves. ${summary}` }
// 옛 단어장에서 요약문 출처 문장을 엑셀로 고쳐 왔으면, 지문에 남은 요약문 대신 고친 문장을 쓴다
const fixedSummary = summary.replace('(A)', 'avoiding').replace('(B)', 'inhibit')
const ivFixed = renderIV({ passageNo: 9, sentence: fixedSummary, answer: 'intensifies', before: 0, after: 0 }, [ivPassage])
check('PART IV — 요약문 출처 문장을 고쳐 왔으면 고친 문장을 쓴다', !/\([AB]\)/.test(ivFixed.text) && ivFixed.text.includes('avoiding'), ivFixed.text)
const ivNext = renderIV({ passageNo: 9, sentence: 'They miss the chance to reflect on themselves.', answer: 'miss', before: 0, after: 1 }, [ivPassage])
check('PART IV — 뒤 문장을 붙여도 요약문은 붙지 않는다', !/\([AB]\)/.test(ivNext.text) && ivNext.atEnd, ivNext.text)
const ivLabel = renderIV({ passageNo: 1, sentence: 'So, living in groups offered advantages.', answer: 'offered', before: 0, after: 0 }, [{ no: 1, english: '(A) So, living in groups offered advantages. (B) This is best seen in markets.' }])
check('PART IV — 옛 지문의 단락 이름표를 찍지 않는다', !ivLabel.text.startsWith('('), ivLabel.text)

// 어법 · 어휘 문항 지문에는 일부러 틀린 말이 있다. 엑셀에서 출처 문장을 바로잡으면 PART IV 도 고친 문장을 써야 한다
// (11/12 완성반 Week03 24번이 지문 원문 "expends more energy" 로 실렸다)
const errS = [
  'Each group learns to tune into a niche of its own.',
  'Listeners tune into recognizable sounds, so the listener expends more energy.',
  'Other species do not ignore the energy they spend.',
  'That is why quiet places matter.',
]
const errPassage = { no: 10, english: errS.join(' ') }
const fixedRows = [
  { id: 'e1', passageNo: 10, surface: 'expends', sentence: errS[1].replace('more', 'less') },
  { id: 'e3', passageNo: 10, surface: 'species', sentence: errS[2].replace('ignore', 'waste') },
  { id: 'e4', passageNo: 10, surface: 'tune into', sentence: errS[1] }, // 같은 문장인데 이 줄은 안 고쳤다
]
const ivItem = (row, ctx = {}) => ({ rowId: row.id, passageNo: row.passageNo, sentence: row.sentence, answer: row.surface, before: 0, after: 0, ...ctx })
const ivOwn = renderIV(ivItem(fixedRows[0]), [errPassage], fixedRows)
check('PART IV — 표에서 고친 출처 문장을 쓴다', ivOwn.text === 'Listeners tune into recognizable sounds, so the listener _______________ less energy.', ivOwn.text)
const ivCtx = renderIV(ivItem(fixedRows[0], { after: 1 }), [errPassage], fixedRows)
check('PART IV — 붙이는 뒤 문장도 다른 줄에서 고친 대로', ivCtx.text.includes('waste the energy') && !ivCtx.text.includes('ignore'), ivCtx.text)
const ivShared = renderIV(ivItem(fixedRows[2]), [errPassage], fixedRows)
check('PART IV — 같은 문장을 다른 줄이 고쳤으면 고친 문장, 앞 문장의 같은 말에 끌리지 않는다',
  ivShared.text === 'Listeners _______________ recognizable sounds, so the listener expends less energy.', ivShared.text)
const ivGlued = renderIV(ivItem({ id: 'g', passageNo: 10, surface: 'expends', sentence: `${errS[0]} ${errS[1]}` }), [errPassage])
check('PART IV — 옛 분리 규칙으로 붙은 두 문장은 고친 문장으로 보지 않는다',
  ivGlued.text === 'Listeners tune into recognizable sounds, so the listener _______________ more energy.', ivGlued.text)

const blankVerb = { id: 'bv', headword: 'intensify', surface: 'intensifies', pos: '동', sentence: summary }
const verbRows = ['adapt', 'blossom', 'carry', 'drift', 'evolve'].map((w, i) => ({ id: `v${i}`, headword: w, surface: w, pos: '동', sentence: `They ${w} slowly.` }))
const alloc = allocate([blankVerb, ...verbRows])
check('PART IV 는 출처 문장에 빈칸이 남은 동사를 쓰지 않는다', !alloc.parts.IV.some((r) => r.id === 'bv') && alloc.parts.IV.length === 5)
check('빈칸이 남은 동사 수를 따로 센다', alloc.stats.blankVerbs === 1 && alloc.stats.verbs === 5, JSON.stringify({ v: alloc.stats.verbs, b: alloc.stats.blankVerbs }))
const fewVerbs = allocate([blankVerb, ...verbRows.slice(0, 4)])
const ivAdvice = shortageAdvice({ part: 'IV', got: 4, need: 5 }, fewVerbs.stats, fewVerbs.thirdDetail)
check('동사가 모자라면 빈칸 남은 문장을 고치라고 한다', ivAdvice.fix === 'fill' && ivAdvice.text.includes('빈칸'), ivAdvice.text)

const { uniqueHint, storyPatternIssues, isBeyondExamDistractor } = await import('../src/lib/quizRules.js')
// 사용자 결정 (Week 03 검수 20번) — 힌트는 두 글자까지. 거기서도 겹치는 말은 함께 정답으로 인정한다
const hPrev = uniqueHint('previous', ['prior', 'preceding', 'earlier'])
check('힌트 — subsequent 의 반의어는 prev 가 아니라 pr, previous · prior · preceding 모두 정답',
  hPrev.hint === 'pr' && hPrev.accepted.join() === 'previous,prior,preceding', JSON.stringify(hPrev))
const hShrink = uniqueHint('shrink', ['shorten'])
check('힌트 — shrink · shorten 은 sh 에서 멈추고 둘 다 정답', hShrink.hint === 'sh' && hShrink.accepted.join() === 'shrink,shorten', JSON.stringify(hShrink))
const hCom = uniqueHint('common', ['collective'])
check('힌트 — common · collective 는 co, 둘 다 정답', hCom.hint === 'co' && hCom.accepted.length === 2, JSON.stringify(hCom))
const hCa = uniqueHint('candid', ['cold'])
check('힌트 — 두 글자로 갈리면 하나만 정답', hCa.hint === 'ca' && hCa.accepted.join() === 'candid', JSON.stringify(hCa))
check('힌트 — 겹치는 말이 없으면 한 글자', uniqueHint('conceal', ['hide', 'conceal']).hint === 'c' && uniqueHint('conceal', ['hide']).accepted.join() === 'conceal')
check('힌트 — 정답이 다른 말의 앞부분이어도 두 글자, 둘 다 정답', uniqueHint('common', ['commonplace']).accepted.join() === 'common,commonplace')
const { resolveHints, checkPart: checkPartIII } = await import('../src/lib/quizClient.js')
const iii = { items: [{ id: 's1', kind: 'antonym', headword: 'stretch', answer: 'shrink', hint: 's', rivals: [] }] }
resolveHints(iii, { antonym: [{ id: 's1', antonyms: ['shrink', 'shorten'] }] })
check('힌트 — 단어장의 다른 반의어도 겹침으로 본다', iii.items[0].hint === 'sh' && iii.items[0].accepted.join() === 'shrink,shorten', JSON.stringify(iii.items[0]))
const oldIII = { items: [{ kind: 'antonym', headword: 'subsequent', answer: 'previous', hint: 'prev' }] }
check('힌트 — 세 글자 이상 드러난 옛 결과는 검사에 짚는다', checkPartIII('III', oldIII).some((x) => x.includes('prev___')))

// 사용자 결정 — 선택지는 고3(수능) 수준까지. 수능 어휘(adversary · harness)는 쓰고, 수능을 넘는 드문 말만 짚는다
check('오답 — 수능을 넘는 드문 말을 알아본다', ['mendicant', 'Junta', 'lapse into oblivion'].every(isBeyondExamDistractor))
check('오답 — 수능 어휘 · 쉬운 말은 통과', !['adversary', 'harness', 'stagnation', 'enemy', 'give up'].some(isBeyondExamDistractor))
const w09story = 'Elena Ruiz spent thirty years as a child psychologist in a coastal town. She watched children sort toys, and she treated each one with patience and respect.'
check('이야기 — "이름 spent N years as a 직업" 도입을 짚는다', storyPatternIssues(w09story).some((x) => x.includes('첫 문장')))
check('이야기 — 덕목으로 끝나면 짚는다', storyPatternIssues(w09story).some((x) => x.includes('마지막')))
check('이야기 — Dr. 같은 약어에서 첫 문장이 끊기지 않는다', storyPatternIssues('Dr. Mina Park had spent twelve years as an immunologist in Busan. She left.').some((x) => x.includes('첫 문장')))
check('이야기 — 장면으로 끝나면 통과', storyPatternIssues('At five in the morning, the dock was dark. Mara checked the ropes. She handed the boy his cap.').length === 0)

const { buildPartIIIPrompt, buildPartVPrompt, buildPartVIPrompt } = await import('../server/quizPrompts.js')
const qItem = { id: 'q', headword: 'stretch', pos: '동', meaning: '늘이다' }
const vPrompt = buildPartVPrompt({ items: [{ ...qItem, synonyms: ['extend', 'lengthen'], antonyms: ['shrink'] }] })
check('PART V — 선택지 낱말은 고3 이내 · 수능을 넘는 말 목록이 실린다', vPrompt.includes('고3(수능) 수준 이내') && vPrompt.includes('mendicant') && !vPrompt.includes('고2'))
// 시험지 검수: 오답이 모두 반대 방향이라 쉬운 반대말을 지우면 풀렸다 → 버리는 오답 1개 이상 + 근접 오답 1개 (정답이 1개인 문항은 아래 [26] (3))
check('PART V — 버리는 오답 1개 이상 · 근접 오답(정답 2~3개 문항은 정확히 1개) · 검수 예시가 실린다',
  vPrompt.includes('문항마다 1개 이상') && vPrompt.includes('정답이 2~3개인 문항은 정확히 1개') && vPrompt.includes('put off') && vPrompt.includes('"버림"'))
check('PART V — 근접 오답은 같은 방향 · 비슷한 형태, 문맥 · 연어 · 사실관계로 틀림', vPrompt.includes('형태가 비슷하지만') && vPrompt.includes('사실관계'))
check('PART V — 오답마다 틀린 이유(reasons)를 받는다', vPrompt.includes('"reasons"') && !vPrompt.includes('"wrongWhy"'))
check('PART V — 고난도 1~2문항을 hard 로 받는다', vPrompt.includes('고난도 문항 1~2개') && vPrompt.includes('"hard"'))
// "반대 뜻 오답은 많아야 2개" 는 모든 문항에 걸던 옛 규칙이다. 지금의 "많아야 2개" 는 정답이 1개인 문항의 버리는 오답에만 건다
check('PART V — "쉬운 단어를 쓰지 마라" · 모든 문항에 걸던 "반대 뜻 오답 2개까지" 는 없다', !vPrompt.includes('쉬운 단어를 쓰지 마라') && !vPrompt.includes('반대 뜻'))

const { checkPart, answerCheckIssues } = await import('../src/lib/quizClient.js')
const vItem = (roles, answers, hard = false) => ({
  sentence: `The ${'word '.repeat(26)}_______________ here.`,
  choices: ['a', 'b', 'c', 'd', 'e'],
  answers,
  roles,
  reasons: roles.map((r) => (r === '정답' ? '' : '이유')),
  hard,
  clues: ['x', 'y'],
  answerCheck: { fits: answers, doubtful: [] },
})
const goodV = { items: [
  vItem(['버림', '정답', '근접', '정답', '정답'], [2, 4, 5], true),
  vItem(['정답', '버림', '근접', '버림', '정답'], [1, 5]),
  vItem(['버림', '정답', '근접', '근접', '버림'], [2]),
  vItem(['정답', '근접', '버림', '정답', '버림'], [1, 4]),
  vItem(['근접', '정답', '정답', '버림', '정답'], [2, 3, 5], true),
] }
check('PART V 검사 — 버림 1+ · 근접 1 · 이유 · 점검 통과 · 고난도 2 이면 걸리지 않는다', checkPart('V', goodV).length === 0, checkPart('V', goodV).join(' · '))
const allOpposite = { items: goodV.items.map((it, i) => (i === 3 ? { ...it, roles: ['정답', '버림', '버림', '정답', '버림'] } : it)) }
check('PART V 검사 — 근접 오답이 없으면(모두 반대 방향) 짚는다', checkPart('V', allOpposite).some((x) => x.includes('29번 — 근접 오답이 0개')))
const twoNear = { items: goodV.items.map((it, i) => (i === 1 ? { ...it, roles: ['정답', '근접', '근접', '버림', '정답'] } : it)) }
check('PART V 검사 — 근접 오답이 2개면 짚는다', checkPart('V', twoNear).some((x) => x.includes('27번 — 근접 오답이 2개')))
const noReason = { items: goodV.items.map((it, i) => (i === 0 ? { ...it, reasons: ['', '', '이유', '', ''] } : it)) }
check('PART V 검사 — 버리는 오답의 이유가 빠지면 짚는다', checkPart('V', noReason).some((x) => x.includes('26번 — 틀린 이유가 없는 오답: a')))
const noHard = { items: goodV.items.map((it) => ({ ...it, hard: false })) }
check('PART V 검사 — 고난도가 없으면 짚는다', checkPart('V', noHard).some((x) => x.includes('고난도 문항이 0개')))
// 복수 정답 점검 — 정답 없이 다시 풀어 본 결과를 정답과 견준다
const ac = (answerCheck) => answerCheckIssues({ choices: ['a', 'b', 'c', 'd', 'e'], answers: [2, 4], answerCheck }, '26번')
check('복수 정답 점검 — 오답을 답으로 고르면 짚는다', ac({ fits: [2, 3, 4], doubtful: [] }).some((x) => x.includes('③ c 도 답으로 읽힘')))
check('복수 정답 점검 — 애매하다고 한 오답을 짚는다', ac({ fits: [2, 4], doubtful: [{ choice: 1, why: '문맥상 가능' }] }).some((x) => x.includes('① a 가 답으로 읽힐 여지')))
check('복수 정답 점검 — 정답을 고르지 않으면 짚는다', ac({ fits: [2], doubtful: [] }).some((x) => x.includes('정답 ④ d')))
check('복수 정답 점검 — 정답과 같으면 통과', ac({ fits: [4, 2], doubtful: [] }).length === 0)
check('복수 정답 점검 — 점검이 실패하면 알린다', ac({ error: 'timeout' }).some((x) => x.includes('점검 실패')))
const { buildPartVCheckPrompt } = await import('../server/quizPrompts.js')
const vCheckPrompt = buildPartVCheckPrompt({ items: [{ id: 'v1', sentence: 'They _______________ it.', choices: ['a', 'b', 'c', 'd', 'e'] }] })
check('복수 정답 점검 프롬프트 — 정답을 싣지 않고 doubtful 을 받는다', vCheckPrompt.includes('id=v1') && vCheckPrompt.includes('① a') && vCheckPrompt.includes('doubtful') && !vCheckPrompt.includes('answers'))
const { wrongReasons } = await import('../src/lib/exportDocx.js')
check('정답해설 — 오답마다 이유 한 마디', wrongReasons({ choices: ['enemy', 'companion', 'acquaintance', 'partner', 'friend'], answers: [2, 4, 5], reasons: ['반대 방향', '', '그냥 아는 사이', '', ''] }) === '① enemy — 반대 방향 / ③ acquaintance — 그냥 아는 사이')

const viPrompt = buildPartVIPrompt({ items: [qItem], opening: 1, ending: 2 })
check('PART VI — 고른 도입 · 마무리 틀이 실린다', viPrompt.includes('대사') && viPrompt.includes('반전'))
check('PART VI — 소개 틀 · 교훈 마무리를 금한다', viPrompt.includes('spent/had spent N years') && viPrompt.includes('교훈'))
check('PART VI — "보편적 가치로 마무리" 는 없다', !viPrompt.includes('가치**로 마무리'))
const iiiPrompt = buildPartIIIPrompt({ derivative: [], synonym: [], antonym: [{ ...qItem, antonyms: ['shrink', 'shorten'] }] })
check('PART III — 같은 첫 글자 다른 답을 rivals 로 받는다', iiiPrompt.includes('rivals') && iiiPrompt.includes('shorten'))

/* 19. Week 03 시험지 검수 ------------------------------------------ */
console.log('\n[19] Week 03 시험지 검수 — a(n) · 정답해설 머리 · 정답 노출 · PART I 점검 · 옛 시험지')
const { neutralArticles } = await import('../src/lib/quizRules.js')
// 35번 "Mina noticed a ___" — 모음으로 시작하는 authenticity 가 후보에서 빠졌다
check('a(n) — "noticed a {35}" 는 a(n)', neutralArticles('Mina noticed a {35} in the old records.') === 'Mina noticed a(n) {35} in the old records.')
check('a(n) — An 은 A(n), an 도 a(n)', neutralArticles('An {31} began. It was an {32}.') === 'A(n) {31} began. It was a(n) {32}.',
  neutralArticles('An {31} began. It was an {32}.'))
check('a(n) — PART V 밑줄 빈칸도', neutralArticles('carried out a _______________ in which') === 'carried out a(n) _______________ in which')
check('a(n) — 이미 a(n) · 낱말 끝의 a · 형용사를 사이에 둔 a 는 그대로',
  neutralArticles('a(n) {35}, data {31}, a deliberate _____') === 'a(n) {35}, data {31}, a deliberate _____')
check('PART V · VI 프롬프트에 a(n) 규칙',
  buildPartVPrompt({ items: [{ ...qItem, synonyms: ['extend'], antonyms: [] }] }).includes('a(n)') && buildPartVIPrompt({ items: [qItem] }).includes('a(n)'))

const { answerHeadText } = await import('../src/lib/exportDocx.js')
// 정답해설 머리에 연도 · 반 · 주차가 빠졌다. 시험지 머리는 Week 03 으로 나왔다
const ah = answerHeadText('겨울학기 단어학습', { year: '2027', klass: '완성', week: '03' })
check('정답해설 머리 — 시험지와 같은 연도 · 반 · 주차', ah === '2027 겨울학기 단어학습 완성반 Week 03 — 정답 및 해설', ah)
check('정답해설 머리 — 비운 칸은 빈칸 없이 뺀다', answerHeadText('겨울학기 단어학습', { year: '2027' }) === '2027 겨울학기 단어학습 — 정답 및 해설')
check('정답해설 머리 — 제목의 연도 · 주차를 쓴다',
  answerHeadText('2027 겨울학기 [실력반] WEEK 09', { year: '2026' }) === '2027 겨울학기 [실력반] Week 09 — 정답 및 해설')

// 배정 — PART IV 문장에 나오는 말은 PART I 로 보내지 않고, PART IV 끼리도 서로의 정답 형태를 드러내지 않는다
const verb = (id, headword, surface, sentence) => ({ id, headword, surface, sentence, pos: '동', meaning: '뜻' })
const noun = (id, headword, sentence, pos = '명') => ({ id, headword, surface: headword, sentence, pos, meaning: '뜻' })
const ivRows = [
  verb('v1', 'induce', 'induced', 'Take emotions induced by television, for example.'),
  verb('v2', 'outweigh', 'outweigh', 'The benefits may outweigh the risks of heat.'),
  verb('v3', 'pinpoint', 'pinpointing', 'They succeed by pinpointing their audience with a unique value proposition.'),
  verb('v6', 'shape', 'shapes', 'Pinpointing the audience shapes a brand.'), // v3 의 정답 형태가 문장에 있다
  verb('v4', 'expend', 'expends', 'In finding a niche, the listener expends less energy.'),
  verb('v5', 'coin', 'coined', 'Haslam coined the term concept creep to describe harm.'),
]
const fillers = ['apple', 'banana', 'cherry', 'dragon', 'eagle', 'falcon', 'garden', 'harbor', 'island', 'jungle', 'kettle', 'lantern']
  .map((w, i) => noun(`f${i}`, w, `A sentence about the ${w}.`))
const w03 = allocate([
  ...ivRows,
  noun('n1', 'niche', 'In finding a niche, the listener expends less energy.'),
  noun('n2', 'value proposition', 'They succeed by pinpointing their audience with a unique value proposition.', '구'),
  noun('n3', 'concept creep', 'Haslam coined the term concept creep to describe harm.', '구'),
  noun('p1', 'set oneself apart', 'Brands set themselves apart.', '구'),
  noun('p2', 'look up to', 'Children look up to them.', '구'),
  ...fillers,
])
const ivIds = w03.parts.IV.map((r) => r.id)
check('PART IV — 다른 문항의 정답 형태가 든 문장의 동사는 고르지 않는다', ivIds.length === 5 && !ivIds.includes('v6'), ivIds.join(','))
const iHeads = w03.parts.I.map((r) => r.headword)
check('PART I — PART IV 문장에 나오는 말(value proposition · concept creep · niche)은 넣지 않는다',
  iHeads.length === 10 && !['value proposition', 'concept creep', 'niche'].some((w) => iHeads.includes(w)), iHeads.join(','))
check('PART I — 그래도 숨길 수 있는 어구는 먼저 넣는다', iHeads[0] === 'set oneself apart' && iHeads[1] === 'look up to', iHeads.join(','))

const { answerExposures, partOneNotes, buildPayloads: payloadsOf, withCurrentRules } = await import('../src/lib/quizClient.js')
const { buildPartI, buildPartIV: partIVOf } = await import('../src/lib/quizBuild.js')
const exIV = partIVOf([ivRows[4], ivRows[1]])
const exTexts = ['In finding a niche, the listener _______________ less energy.', 'The benefits may _______________ the risks; she expends little.']
const ex = answerExposures({ partI: buildPartI([noun('n1', 'niche', '')]), partIV: exIV, partIVTexts: exTexts })
check('정답 노출 — PART IV 문장의 PART I 정답(niche)', ex.some((e) => e.rowId === 'v4' && e.text.includes('PART I 1번 정답 niche')), JSON.stringify(ex.map((e) => e.text)))
check('정답 노출 — PART IV 다른 문항의 정답 형태(expends)', ex.some((e) => e.rowId === 'v2' && e.text.includes('PART IV 21번 정답 expends')), JSON.stringify(ex.map((e) => e.text)))
const exNiches = answerExposures({ partI: buildPartI([noun('n1', 'niche', '')]), partIV: partIVOf([]), gen: { byPart: { V: { result: { items: [{ sentence: 'Species occupy different niches _____ here.' }] } } } } })
check('정답 노출 — 굴절형(niches)도, PART V 문장도', exNiches.length === 1 && exNiches[0].text.startsWith('PART V 26번'), JSON.stringify(exNiches))
const exIII = answerExposures({ gen: { byPart: { III: { result: { items: [{ answer: 'previous', accepted: ['previous', 'prior', 'preceding'] }] } }, VI: { result: { story: 'She had no prior {31} at all.' } } } } })
check('정답 노출 — PART III 인정 정답(prior)이 PART VI 글에', exIII.length === 1 && exIII[0].text === 'PART VI 글에 PART III 16번 정답 prior 이(가) 드러남', JSON.stringify(exIII))
check('정답 노출 — 없으면 빈 목록', answerExposures({ partI: buildPartI([noun('f', 'apple', '')]), partIV: exIV, partIVTexts: exTexts.slice(0, 1) }).every((e) => !e.text.includes('apple')))

// 재료 — PART V · VI 에 PART I 정답을 쓰지 말라고, PART III 에는 PART IV 문장에 나오는 후보를 고르지 말라고 넘긴다
const pl = payloadsOf({
  ...w03.parts,
  III: { derivative: [], synonym: [{ ...noun('s1', 'calm', ''), synonyms: [{ word: 'serenity' }, { word: 'energy' }] }], antonym: [] },
})
check('재료 — V · VI 에 PART I 정답을 쓰지 말 낱말로', pl.V.avoid.join() === iHeads.join() && pl.VI.avoid.join() === iHeads.join(), pl.V.avoid.join())
check('재료 — III 후보 가운데 PART IV 문장에 나오는 말(energy)', JSON.stringify(pl.III.synonym[0].avoid) === '["energy"]', JSON.stringify(pl.III.synonym[0].avoid))
check('재료 — PART I 점검에 10문항', pl.I.items.length === 10 && pl.I.items[0].prompt && pl.I.items[0].answer === 'set oneself apart')
const viAvoid = buildPartVIPrompt({ items: [qItem], avoid: ['niche', 'concept creep'] })
check('PART VI 프롬프트 — 쓰지 말 낱말이 실린다', viAvoid.includes('글에 쓰지 말 낱말') && viAvoid.includes('concept creep'))
check('PART III 프롬프트 — 고르지 말 후보가 실린다', buildPartIIIPrompt({ derivative: [], synonym: [{ ...qItem, synonyms: ['extend'], avoid: ['extend'] }], antonym: [] }).includes('정답으로 고르지 말 것: extend'))

// PART I 점검 — 7번 "다르게" 는 differently 로 쓴다(뜻을 좁힘), 5번 "정서적인" 은 emotional 과 겹친다(채점 기준)
const { buildPartICheckPrompt } = await import('../server/quizPrompts.js')
const iPrompt = buildPartICheckPrompt({ items: [{ id: 'd1', no: 7, prompt: '다르게', answer: 'differentially', pos: '부', synonyms: 'differently' }] })
check('PART I 점검 프롬프트 — 다른 낱말 · likely · 좁힌 뜻을 받는다',
  iPrompt.includes('differently') && iPrompt.includes('"likely"') && iPrompt.includes('차등적으로') && iPrompt.includes('정서적인'))
const p1Rows = [
  { id: 'd1', headword: 'differentially', pos: '부', meaning: '다르게', synonyms: [{ word: 'differently' }] },
  { id: 'a1', headword: 'affective', pos: '형', meaning: '정서적인', synonyms: [{ word: 'emotional' }] },
  { id: 'c1', headword: 'causal', pos: '형', meaning: '인과적인', synonyms: [] },
]
const p1Check = { items: [
  { id: 'd1', others: [{ word: 'differently', likely: true, why: '훨씬 흔함' }], prompt: '차등적으로' },
  { id: 'a1', others: [{ word: 'emotional', likely: false }], prompt: '' },
  { id: 'c1', others: [{ word: 'Causal', likely: true }], prompt: '' }, // 정답 자신(굴절 · 대소문자)은 다른 말로 치지 않는다
] }
const notes = partOneNotes(p1Check, buildPartI(p1Rows))
check('PART I 점검 — 정답 자신은 빼고 두 문항', notes.length === 2, JSON.stringify(notes.map((n) => n.answer)))
check('PART I 점검 — 흔한 말이면 좁힌 뜻을 제안', notes[0]?.no === 1 && notes[0].likely && notes[0].suggestion === '차등적으로', JSON.stringify(notes[0]))
check('PART I 점검 — 들어맞기만 하면 채점 기준', notes[1]?.no === 2 && !notes[1].likely, JSON.stringify(notes[1]))
const narrowed = buildPartI(p1Rows, 1, { d1: '차등적으로' })
check('PART I — 바꾼 뜻으로 문항을 낸다', narrowed[0].prompt === '차등적으로' && narrowed[0].meaning === '차등적으로' && narrowed[1].prompt === '정서적인')
check('PART I — 바꾼 문항은 applied', partOneNotes(p1Check, narrowed, { d1: '차등적으로' })[0].applied === true)
check('PART I — 어구는 바꾼 뜻에도 낱말 수', buildPartI([{ id: 'x', headword: 'set oneself apart', meaning: '돋보이다' }], 1, { x: '자신을 돋보이게 하다' })[0].prompt === '자신을 돋보이게 하다 (3)')

// 그 전에 만든 시험지 — 다시 만들지 않고 내려받아도 지금 규칙(두 글자 힌트 · 인정 정답 · a(n))이 입혀진다
const oldGen = {
  payloads: { III: { antonym: [{ id: 'a', antonyms: ['prior', 'preceding'] }] } },
  byPart: {
    III: { result: { items: [{ id: 'a', kind: 'antonym', headword: 'subsequent', answer: 'previous', hint: 'prev', rivals: [] }] }, issues: ['옛 검사'] },
    VI: { result: { story: 'Mina noticed a {35} in the old records.' } },
  },
}
const nowGen = withCurrentRules(oldGen)
const nowIII = nowGen.byPart.III.result.items[0]
check('옛 시험지 — 힌트 pr · 세 말 모두 정답', nowIII.hint === 'pr' && nowIII.accepted.join() === 'previous,prior,preceding', JSON.stringify(nowIII))
check('옛 시험지 — a(n) · 옛 검사 다시 셈', nowGen.byPart.VI.result.story.includes('a(n) {35}') && !nowGen.byPart.III.issues.includes('옛 검사'))
check('옛 시험지 — 저장된 값은 그대로', oldGen.byPart.III.result.items[0].hint === 'prev' && oldGen.byPart.VI.result.story.includes(' a {35}'))

/* 20. Week 02 시험지 검수 ------------------------------------------ */
console.log('\n[20] Week 02 시험지 검수 — 머리 연도 · 어구가 있으면 "말"')
const { headFromTitle, instructionOf } = await import('../src/lib/exportDocx.js')
// 단어장 · 파일은 2027 인데 시험지 머리와 정답해설에 2026 — 제목을 "겨울학기 단어학습" 으로 바꾸며 연도가 빠지고 칸의 올해가 찍혔다
check('제목의 연도 · 주차를 머리 칸으로', JSON.stringify(headFromTitle('2027 겨울학기 완성반 Week02', { year: '2026', klass: '완성', week: '' })) ===
  JSON.stringify({ year: '2027', klass: '완성', week: '02' }), JSON.stringify(headFromTitle('2027 겨울학기 완성반 Week02', { year: '2026', klass: '완성', week: '' })))
check('제목에 없으면 칸 그대로', JSON.stringify(headFromTitle('겨울학기 단어학습', { year: '2027', klass: '완성', week: '03' })) === JSON.stringify({ year: '2027', klass: '완성', week: '03' }))
check('WEEK_09 · 9주차도 숫자만 옮긴다 (두 자리로)', headFromTitle('2027_겨울학기_[실력반]_WEEK_09', {}).week === '09' && headFromTitle('겨울학기 9주차', {}).week === '09')

// store — persist 가 window.localStorage 를 찾으므로 잠깐 메모리 저장소를 붙인다(다른 검사에 새지 않게 맨 끝에서)
const memStore = new Map()
globalThis.window = { localStorage: { getItem: (k) => memStore.get(k) ?? null, setItem: (k, v) => memStore.set(k, String(v)), removeItem: (k) => memStore.delete(k) } }
const { useStore } = await import('../src/store.js')
delete globalThis.window
const st = useStore.getState
st().setQuizHead({ year: '2026', klass: '', week: '' }) // 처음 채워지는 올해
st().loadWordbook({ rows: [{ id: 'w', headword: 'a' }], passages: [], docTitle: '2027 겨울학기 완성반 Week02' })
check('단어장을 불러오면 제목의 연도 · 주차가 칸에', st().quizHead.year === '2027' && st().quizHead.week === '02', JSON.stringify(st().quizHead))
st().setQuizHead({ year: '2026' }) // 칸이 올해로 남아 있던 경우
st().setDocTitle('겨울학기 단어학습')
const lead02 = testHeadParts(st().docTitle, st().quizHead).lead
check('제목에서 연도를 지우면 그 연도가 머리에 남는다', lead02.startsWith('2027 겨울학기 단어학습') && st().quizHead.week === '02', lead02)
st().reset()
check('초기화해도 연도는 남고 반 · 주차는 비운다', st().quizHead.year === '2027' && !st().quizHead.week && !st().quizHead.klass, JSON.stringify(st().quizHead))
st().setQuizHead({ year: '2026' })
st().loadWordbook({ rows: [{ id: 'a', headword: 'a' }], passages: [], docTitle: '겨울학기 A' })
st().loadWordbook({ rows: [{ id: 'b', headword: 'b' }], passages: [], docTitle: '겨울학기 B' }) // A 가 보관된다 (연도 2026)
st().setQuizHead({ year: '2027' })
st().restorePrevWork()
check('되살려도 지금 연도', st().docTitle === '겨울학기 A' && st().quizHead.year === '2027', JSON.stringify([st().docTitle, st().quizHead]))

// 30번 선지에 point of view · case in point — "적절한 단어를" 이 아니라 "적절한 말을" (Week 01 과 같게)
const v02 = { items: [{ choices: ['exception', 'point of view', 'obstacle', 'case in point', 'contradiction'] }] }
check('PART V — 선지에 어구가 있으면 "적절한 말을"', instructionOf('V', v02) === '빈칸에 들어가기에 적절한 말을 모두 고르시오.', instructionOf('V', v02))
check('PART V — 낱말뿐이면 "적절한 단어를"', instructionOf('V', { items: [{ choices: ['outbreak', 'flare-up'] }] }) === '빈칸에 들어가기에 적절한 단어를 모두 고르시오.')
check('PART II · III 도 어구가 있으면 "말"',
  instructionOf('II', { definitions: [{ headword: 'reluctant' }], distractor: { word: 'at odds' } }).includes('해당하는 말을') &&
  instructionOf('III', { items: [{ left: 'hide', right: 'conceal', headword: 'absorb', answer: 'take in' }] }).startsWith('주어진 두 말의'))
check('PART III — 어구가 없으면 원래 문구', instructionOf('III', { items: [{ left: 'a', right: 'b', headword: 'c', answer: 'd' }] }) === '주어진 두 단어의 관계와 같도록 빈칸에 알맞은 단어를 쓰시오.')
check('PART I · IV · VI 은 그대로', instructionOf('VI', {}) === '글의 빈칸에 들어갈 낱말을 보기에서 고르시오.')

/* 21. 지문 나누기 — 장문 독해 (Week 07) --------------------------- */
console.log('\n[21] 지문 나누기 — 지문 뒤에 문항이 오는 장문 독해')
const { stripInsertionMarks: stripMarks } = await import('../src/lib/passages.js')
const body = (topic) => [`${topic} shapes how we live every day.`, `Most people never notice ${topic.toLowerCase()} at all.`, `Yet ${topic.toLowerCase()} changes slowly over time.`]
const titleChoices = ['① Blending In: When Tech Stops Feeling Like Tech', '② Digital Interfaces Are Becoming Too Complicated!', '③ Out-of-body Experience', '④ How Software Affects Work', '⑤ Wearable Technology']
const vocabChoices = '① (a) ② (b) ③ (c) ④ (d) ⑤ (e)'

// 수능완성 Ch13 — 지문 번호 "1." 뒤에 문항 번호 "<01>" "<02>" 가 따로 붙는다. 문항 번호가 더 많아 지문 번호로 잡히면 1번 지문이 버려졌다
const ch13 = [
  '1. [13강 기출 Practice]   다음 글을 읽고 물음에 답하시오.',
  'In design, people are no longer (a) aware of the technology. They (b) hidden the seams inside.',
  ...body('Seamlessness'),
  '*seamlessness: 이음매 없음',
  '<01> 윗글의 제목으로 가장 적절한 것은?', ...titleChoices,
  '<02> 밑줄 친 (a)~(e) 중에서 문맥상 낱말의 쓰임이 적절하지 않은 것은?', vocabChoices,
  '기술적 설계에서 이음매 없음을 향한 열망은 일상에 녹아드는 것을 목표로 한다.',
  '', '2. [13강 01~02]   다음 글을 읽고 물음에 답하시오.',
  'Young children already use sophisticated methods for deciding whom to trust.', ...body('Trust'),
  '<03> 윗글의 제목으로 가장 적절한 것은?', ...titleChoices,
  '<04> 밑줄 친 (a)~(e) 중에서 문맥상 낱말의 쓰임이 적절하지 않은 것은?', vocabChoices,
  '아이들은 누구를 믿을지 결정하기 위해 정교한 방법을 사용한다.',
  '', '3. [13강 03~05]   다음 글을 읽고 물음에 답하시오.',
  '(A) Sally decided to try to rest. Sally couldn\'t stay mad at her if (a) she tried.',
  '(B) His green eyes danced. (b) She used to wish she got his blond hair.', ...body('Family'),
  '<05> 주어진 글 (A)에 이어질 내용을 순서에 맞게 배열한 것으로 가장 적절한 것은?', '① (B)-(D)-(C) ② (C)-(B)-(D) ③ (C)-(D)-(B) ④ (D)-(B)-(C) ⑤ (D)-(C)-(B)',
  '<06> 밑줄 친 (a)~(e) 중에서 가리키는 대상이 나머지 넷과 다른 것은?', vocabChoices,
  '<07> 윗글에 관한 내용으로 적절하지 않은 것은?', '① Lucy는 Sally의 배 위로 뛰어올랐다.', '② Sally는 곱슬머리를 물려받았다.', '③ Lucy는 하이 파이브를 했다.',
  'Sally는 쉬어 보기로 결심했다.',
].join('\n')
const c13 = splitP(ch13)
check('Ch13 — 지문 번호 셋을 모두 찾는다', c13.passages.length === 3 && c13.markerStyle === 'dot', `${c13.passages.length}개 · ${c13.markerStyle}`)
check('Ch13 — 1번 지문이 살아 있다', /^In design, people are no longer aware/.test(c13.passages[0]?.english || ''), c13.passages[0]?.english)
check('Ch13 — 밑줄 표시 (a)~(e) 는 걷는다 (문장 첫머리 (b) She 포함)',
  !/\([a-e]\)/.test(c13.passages.map((p) => p.english).join(' ')) && /She used to wish/.test(c13.passages[2]?.english || ''))
check('Ch13 — 선지 · 순서 보기는 지문에 없다', !/Blending In|\(B\)-\(D\)/.test(c13.passages.map((p) => p.english).join(' ')))

// 장문 독해 문제집 — 지문 머리는 "[1~2]", "1." "2." 는 지문 뒤에 오는 문항 번호다. <보기> 문장과 [P1] 이름표도 있다
const workbook7 = [
  'WEEK 07. 장문 독해', '',
  '[1~2] 다음 글을 읽고, 물음에 답하시오.', 'Few pick up a novel and criticize it for being unreal.', ...body('Fiction'),
  '* scorn: 비웃음',
  '1. 윗글의 제목으로 가장 적절한 것은?', '① Drawn to the Unreal ② What True Stories Teach ③ The Science of Plot ④ Why We Read ⑤ Fiction Today',
  '2. 밑줄 친 (a)~(e) 중에서 문맥상 낱말의 쓰임이 적절하지 않은 것은?', vocabChoices,
  '[3~4] 다음 글을 읽고 물음에 답하시오.',
  '[P1] If human beings are naturally inclined to cooperate, why do relationships become competitive?',
  '[P2] Social dilemmas occur when members of a group are in conflict.', ...body('Cooperation'),
  '3. 윗글의 내용과 일치하지 않는 것을 모두 고른 것은?', '＜보기＞',
  '(a) Although human beings prefer cooperation, relationships become competitive.',
  '(b) Natural public goods remain sustainable only if used wisely.',
  '(c) The harvesting dilemma is worsened by a time delay.',
  '① (a), (b) ② (a), (c) ③ (b), (c) ④ (a), (b), (c) ⑤ (b)',
  '4. 윗글의 빈칸에 들어갈 말로 가장 적절한 것은?', '① cooperation pays ② greed wins ③ time heals ④ rules fail ⑤ none',
].join('\n')
const w7 = splitP(workbook7)
check('문제집 — 범위 머리 [1~2] [3~4] 로 지문 둘', w7.passages.length === 2, `${w7.passages.length}개 · ${w7.markerStyle}`)
check('문제집 — 첫 지문이 살아 있다', /^Few pick up a novel/.test(w7.passages[0]?.english || ''), w7.passages[0]?.english)
check('문제집 — <보기> 문장은 지문에 없다', !/Although human beings prefer|harvesting dilemma/.test(w7.passages[1]?.english || ''), w7.passages[1]?.english)
check('문제집 — [P1] 이름표는 걷는다', /^If human beings/.test(w7.passages[1]?.english || '') && !/\[P\d\]/.test(w7.passages[1]?.english || ''))

// 내신 시험지 — 낱문항 지문 "1." 사이에 "[3~4]" 묶음이 끼어 있다. 묶음 지문이 2번 지문에 붙으면 안 된다
const mixedExam = [
  '1. 다음 글의 주제로 가장 적절한 것은?', 'Historically, the walrus was hunted to near extinction.', ...body('Hunting'), ...titleChoices, '',
  '2. 다음 글의 요지로 가장 적절한 것은?', 'The electronic exchange of data is now required.', ...body('Data'), ...titleChoices, '',
  '[3~4] 다음 글을 읽고, 물음에 답하시오.', 'A woman became subject to rumors at work.', ...body('Rumor'),
  '3. 윗글의 제목으로 가장 적절한 것은?', ...titleChoices,
  '4. 윗글의 요지로 가장 적절한 것은?', ...titleChoices, '',
  '5. 다음 글의 제목으로 가장 적절한 것은?', 'The shift from oral to literate culture changed memory.', ...body('Writing'), ...titleChoices,
].join('\n')
const mx = splitP(mixedExam)
check('내신 — 낱문항 지문과 묶음 지문을 모두 가른다', mx.passages.length === 4, mx.passages.map((p) => p.english.slice(0, 20)).join(' | '))
check('내신 — 묶음 지문이 앞 지문에 붙지 않는다', !/rumors/.test(mx.passages[1]?.english || '') && /^A woman became/.test(mx.passages[2]?.english || ''))

// 지문 번호가 따로 없고 지문 뒤에 문항 번호만 있는 문서 — 첫 문항 앞의 글이 첫 지문이다
const passageFirst = [
  'Many animals pursue a mixed strategy of accumulating fat.', ...body('Body size'),
  '1. 윗글의 제목으로 가장 적절한 것은?', ...titleChoices, '',
  'Writing of a commentary on Tolstoy, the critic agrees with Lenin.', ...body('Literature'),
  '2. 윗글의 제목으로 가장 적절한 것은?', ...titleChoices,
].join('\n')
const pf = splitP(passageFirst)
check('지문 → 문항 순서 — 첫 지문도 살린다', pf.passages.length === 2 && /^Many animals/.test(pf.passages[0]?.english || ''), pf.passages.map((p) => p.english.slice(0, 20)).join(' | '))

// 수능완성 Week 04~06 처럼 "1. [7강 기출 Practice] 발문" 다음에 지문이 오는 문서는 그대로
const headFirst = [1, 2, 3].flatMap((n) => [`${n}. [7강 0${n}] 다음 빈칸에 들어갈 말로 가장 적절한 것은?`, `Animals of group ${n} live here.`, ...body(`Topic${n}`), ...titleChoices, ''])
const hf = splitP(headFirst.join('\n'))
check('발문 뒤에 지문이 오는 문서는 그대로 "1." 로 나눈다', hf.passages.length === 3 && hf.markerStyle === 'dot' && /^Animals of group 1/.test(hf.passages[0].english), `${hf.passages.length}개 · ${hf.markerStyle}`)

check('밑줄 표시 (a) 는 걷고 대문자 (A) 는 둔다', stripMarks('people are no longer (a) aware of it.') === 'people are no longer aware of it.' && stripMarks('(A) conversation') === '(A) conversation')
check('[P2] 단락 이름표', stripParagraphLabel('[P2] Social dilemmas occur.') === 'Social dilemmas occur.')

/* 22. PART V 선지 자리 · 문항 순서 ---------------------------------- */
console.log('\n[22] PART V — 선지 자리와 문항 순서는 코드가 다시 놓는다')
const { arrangePartV, generateQuizParts } = await import('../src/lib/quizClient.js')
// AI 가 매주 내던 틀 그대로 (완성반 Week 2: ①③⑤ · ②⑤ · ①③⑤ · ②⑤ · ④). 낱말에 문항 · 원래 자리 · 정답 여부를 적어 둔다
const AI_PATTERN = [[1, 3, 5], [2, 5], [1, 3, 5], [2, 5], [4]]
const aiPartV = () => ({
  items: AI_PATTERN.map((answers, q) => {
    const isAnswer = (k) => answers.includes(k + 1)
    // 정답이 1개인 문항은 근접 오답이 둘이다 (버리는 오답은 많아야 2개)
    const nearAt = [0, 1, 2, 3, 4].filter((k) => !isAnswer(k)).slice(0, answers.length === 1 ? 2 : 1)
    return {
      id: `v${q}`,
      sentence: `Sentence ${q} ${'word '.repeat(24)}_______________ here.`,
      choices: [0, 1, 2, 3, 4].map((k) => `q${q}c${k}${isAnswer(k) ? 'A' : 'x'}`),
      answers,
      roles: [0, 1, 2, 3, 4].map((k) => (isAnswer(k) ? '정답' : nearAt.includes(k) ? '근접' : '버림')),
      reasons: [0, 1, 2, 3, 4].map((k) => (isAnswer(k) ? '' : `이유 q${q}c${k}`)),
      hard: q === 0,
      clues: ['x', 'y'],
    }
  }),
})
const rng = (seed) => {
  let a = seed >>> 0
  return () => {
    a = (a + 0x6d2b79f5) >>> 0
    let x = a
    x = Math.imul(x ^ (x >>> 15), x | 1)
    x ^= x + Math.imul(x ^ (x >>> 7), x | 61)
    return ((x ^ (x >>> 14)) >>> 0) / 4294967296
  }
}
/** 선지 · 정답 · 역할 · 이유가 한 묶음으로 옮겨졌는지 — 낱말에 적어 둔 것과 견준다 */
const intact = (it) =>
  it.choices.every((c, k) => {
    const answer = c.endsWith('A')
    return (
      it.answers.includes(k + 1) === answer &&
      (it.roles[k] === '정답') === answer &&
      it.reasons[k] === (answer ? '' : `이유 ${c.slice(0, -1)}`)
    )
  })
const comboOf = (it) => it.answers.map((n) => '①②③④⑤'[n - 1]).join('')

const RUNS = 300
const posCount = [0, 0, 0, 0, 0]
const firstCount = { 1: 0, 2: 0, 3: 0 }
const firstCombo = new Set()
let allIntact = true, allKept = true, sorted = true, neverStuck = true, noSameCombo = true, moved = 0, reordered = 0
for (let s = 1; s <= RUNS; s += 1) {
  const before = aiPartV()
  const out = arrangePartV(aiPartV(), rng(s)).items
  if (!out.every(intact)) allIntact = false
  if (out.map((it) => it.id).sort().join() !== before.items.map((it) => it.id).sort().join() || out.some((it) => it.choices.length !== 5)) allKept = false
  if (out.some((it) => it.answers.join() !== [...it.answers].sort((a, b) => a - b).join())) sorted = false
  const per = [0, 0, 0, 0, 0]
  for (const it of out) for (const n of it.answers) per[n - 1] += 1
  per.forEach((c, k) => { posCount[k] += c })
  if (per.some((c) => c === 0 || c === out.length)) neverStuck = false
  if (new Set(out.map(comboOf)).size !== out.length) noSameCombo = false
  if (out.map(comboOf).join(' ') !== before.items.map(comboOf).join(' ')) moved += 1
  if (out.map((it) => it.id).join() !== before.items.map((it) => it.id).join()) reordered += 1
  firstCount[out[0].answers.length] += 1
  firstCombo.add(comboOf(out[0]))
}
const share = posCount.map((c) => Math.round((c / (RUNS * 5)) * 100))
check('선지를 옮겨도 정답 번호 · roles · reasons 가 선지를 따라간다', allIntact)
check('문항 5개 · 선지 5개가 그대로 있다', allKept)
check('정답 번호는 작은 것부터', sorted)
check('AI 가 낸 자리 그대로 남는 일이 없다', moved === RUNS, `${moved}/${RUNS}`)
check('한 자리가 다섯 문항 내내 정답이거나 내내 오답인 일이 없다', neverStuck)
check('정답 조합이 같은 문항이 없다 (①③⑤ · ①③⑤)', noSameCombo)
// 한 번에 정답 11개를 다섯 자리에 놓으므로 한 자리는 3개다. 그 남는 하나가 늘 같은 자리에 가면 안 된다
check('자리별 정답 비율이 고르다 (① ~ ⑤ 모두 42~46%, 고르면 44%)', share.every((p) => p >= 42 && p <= 46), share.map((p, k) => `${'①②③④⑤'[k]} ${p}%`).join(' '))
check('문항 순서도 섞인다 — 첫 문항이 늘 정답 3개가 아니다', reordered > RUNS * 0.9 && [1, 2, 3].every((n) => firstCount[n] > RUNS * 0.1), `정답 1개 ${firstCount[1]} · 2개 ${firstCount[2]} · 3개 ${firstCount[3]}`)
check('첫 문항의 정답 조합이 여러 가지다', firstCombo.size >= 10, `${firstCombo.size}가지`)
check('다시 놓은 뒤에도 PART V 검사에 걸리지 않는다', checkPart('V', arrangePartV(aiPartV(), rng(5))).filter((x) => !x.includes('단어 문장')).length === 0, checkPart('V', arrangePartV(aiPartV(), rng(5))).join(' · '))

// 정답 번호가 선지 밖을 가리키는 문항은 손대지 않는다 (검사가 짚는다). 나머지는 섞는다
const broken = aiPartV()
broken.items[1] = { ...broken.items[1], answers: [2, 7] }
broken.items[3] = { ...broken.items[3], choices: undefined }
const brokenOut = arrangePartV(broken, rng(9)).items
check('고장 난 문항은 그대로 두고 나머지만 다시 놓는다',
  brokenOut.find((it) => it.id === 'v1').choices.join() === aiPartV().items[1].choices.join() &&
    brokenOut.find((it) => it.id === 'v3').choices === undefined &&
    brokenOut.filter((it) => !['v1', 'v3'].includes(it.id)).every(intact))
check('문항이 없으면 그대로 돌려준다', arrangePartV({ items: [] }).items.length === 0 && arrangePartV(null) === null)

// 생성 흐름 — 다시 놓은 뒤에 복수 정답 점검을 부른다. 점검이 받는 선지 순서가 시험지에 실리는 순서와 같아야 한다
const realFetch = globalThis.fetch
let sentToCheck = null
globalThis.fetch = async (_url, init) => {
  const body = JSON.parse(init.body)
  let result = {}
  if (body.part === 'V') result = aiPartV()
  if (body.part === 'VCHECK') {
    sentToCheck = body.payload.items
    // 정답을 모르는 채 푼 것처럼 — 받은 선지 가운데 정답 낱말의 번호를 그대로 돌려준다
    result = { items: sentToCheck.map((it) => ({ id: it.id, fits: it.choices.map((c, k) => (c.endsWith('A') ? k + 1 : 0)).filter(Boolean), doubtful: [] })) }
  }
  return { ok: true, status: 200, json: async () => ({ result, usage: null, durationMs: 1 }) }
}
let made
try {
  made = await generateQuizParts({ parts: plain.parts, model: 'm', effort: 'e', only: ['V'] })
} finally {
  globalThis.fetch = realFetch
}
const madeV = made.byPart.V
check('생성 — PART V 결과가 다시 놓여 저장된다', madeV.result.items.every(intact) && madeV.result.items.map(comboOf).join(' ') !== aiPartV().items.map(comboOf).join(' '), madeV.result.items.map(comboOf).join(' '))
check('생성 — 복수 정답 점검이 다시 놓은 순서를 받는다',
  sentToCheck?.length === 5 && sentToCheck.every((s, i) => s.id === madeV.result.items[i].id && s.choices.join() === madeV.result.items[i].choices.join()))
check('생성 — 점검 결과가 정답과 맞아 걸리는 것이 없다', !madeV.issues.some((x) => /답으로 읽힘|고르지 않음|확신하지 못함|어긋남/.test(x)), madeV.issues.join(' · '))

/* 23. 지문 + 단어장 → 바로 시험지 ------------------------------- */
console.log('\n[23] 지문을 넣고 단어장을 불러오면 — 넣어 둔 지문에 이어 바로 시험지로')
const { linkRowsToPassages } = await import('../src/lib/importXlsx.js')
const { buildPartIV: buildIV } = await import('../src/lib/quizBuild.js')
// 넣어 둔 지문 둘 — 단어장의 지문(p1)은 둘째 자리(번호 2)에 있다. 파일 번호와 지금 번호가 다를 수 있다
const entered = [
  { id: 'f1-1', no: 1, label: 'SR-1', english: passages[1].english, korean: '' },
  { id: 'f1-2', no: 2, label: 'SR-2', english: p1.english, korean: '' },
]
// 검수를 거친 단어장 — 숨김 시트가 없어 지문 번호를 모르고(출처 칸은 글자), 지문도 없다
const reviewed = editRows.map((r) => ({ ...r, passageNo: undefined, passageLabel: 'SR12' }))
const linkedAll = linkRowsToPassages(reviewed, entered)
check('출처 문장이 있는 지문에 잇는다', linkedAll.linked === 4 && linkedAll.rows.every((r) => r.passageNo === 2), JSON.stringify(linkedAll.rows.map((r) => r.passageNo)))
check('보이는 출처 이름은 단어장 것 그대로', linkedAll.rows.every((r) => r.passageLabel === 'SR12'))
check('받은 줄은 건드리지 않는다', reviewed.every((r) => r.passageNo === undefined) && linkedAll.rows[0] !== reviewed[0])
check('출처 칸이 비었으면 지문 이름을 쓴다', linkRowsToPassages([{ ...reviewed[0], passageLabel: '' }], entered).rows[0].passageLabel === 'SR-2')

// 숫자 출처("1")는 파일을 만들 때의 번호다. 지금 지문 번호와 달라도 문장이 있는 지문을 따른다
const relinked = linkRowsToPassages([{ ...reviewed[0], passageNo: 1, passageLabel: '1' }], entered).rows[0]
check('옛 번호가 아니라 문장이 있는 지문을 따른다', relinked.passageNo === 2 && relinked.passageLabel === '1', JSON.stringify([relinked.passageNo, relinked.passageLabel]))

// 검수에서 출처 문장의 낱말 하나를 고친 줄 — 가장 닮은 문장이 있는 지문에 잇는다
const fixedWord = sents[2].replace(/\b(\w{5,})\b/, 'CHANGED')
const nearLinked = linkRowsToPassages([{ ...reviewed[2], sentence: fixedWord }], entered)
check('출처 문장을 고친 줄도 닮은 문장으로 잇는다', fixedWord !== sents[2] && nearLinked.linked === 1 && nearLinked.rows[0].passageNo === 2, fixedWord.slice(0, 50))

const stray = linkRowsToPassages([...reviewed, { id: 'x', headword: 'stray', surface: 'stray', sentence: 'This sentence was never part of any passage at all.', passageNo: 1, passageLabel: '1' }], entered)
check('지문에 없는 문장의 줄은 잇지 않고 알린다', stray.linked === 4 && stray.unlinked.join() === 'stray' && stray.rows[4].passageNo === undefined, JSON.stringify(stray.unlinked))
check('출처 문장이 빈 줄도 잇지 않는다', linkRowsToPassages([{ id: 'e', headword: 'empty', sentence: '' }], entered).unlinked.join() === 'empty')

// 같은 문장이 두 지문에 있으면 출처 칸이 가리키는 쪽
const twin = [
  { id: 'a', no: 1, label: 'A-1', english: p1.english },
  { id: 'b', no: 2, label: 'B-1', english: p1.english },
]
check('같은 문장이 두 지문에 있으면 출처 칸의 지문', linkRowsToPassages([{ ...reviewed[0], passageLabel: 'B-1' }], twin).rows[0].passageNo === 2 &&
  linkRowsToPassages([{ ...reviewed[0], passageLabel: '없는 이름' }], twin).rows[0].passageNo === 1)
check('지문이 없으면 하나도 잇지 않는다', linkRowsToPassages(reviewed, []).linked === 0)

// 이은 줄로 PART IV 가 앞뒤 문장을 붙인다 — 지문 없이 불러오면 출처 문장 하나뿐이다
const ivRow = linkedAll.rows[2] // occur — 지문 셋째 문장
const ivItem23 = { ...buildIV([ivRow]).items[0], before: 1, after: 0 }
const withCtx = renderIV(ivItem23, entered, linkedAll.rows)
const noCtx = renderIV({ ...buildIV([reviewed[2]]).items[0], before: 1, after: 0 }, entered, reviewed)
check('이은 줄은 PART IV 에 앞 문장이 붙는다', withCtx.text.startsWith(sents[1].slice(0, 30)) && withCtx.text.includes('_______________') && !withCtx.atStart, withCtx.text.slice(0, 60))
check('잇지 않은 줄은 출처 문장 하나뿐', noCtx.atStart && noCtx.atEnd && !noCtx.text.startsWith(sents[1].slice(0, 30)))

// store — 지문 · 파일 목록은 남기고 표만 받아 ④ 로
st().reset()
st().dismissPrevWork()
const files23 = [{ key: 'f1', name: 'SR12.docx', text: 'x', tag: 'SR12', count: 2 }]
st().loadPassages({ passages: entered, sourceFiles: files23 })
st().loadWordbook({ rows: linkedAll.rows, docTitle: 'SR12', keepPassages: true })
check('넣어 둔 지문 · 파일 목록이 남는다', st().passages.length === 2 && st().passages[1].id === 'f1-2' && st().sourceFiles.length === 1)
check('표를 받아 ④ 시험지로 간다', st().step === 'quiz' && st().rows.length === 4 && Boolean(st().confirmedAt) && st().quizzes.length === 0)
check('밀려난 작업이 없으면 보관 띠를 띄우지 않는다', st().prevWork === null)
check('제목이 비어 있었으면 파일 제목', st().docTitle === 'SR12')

st().setStep('input')
st().setDocTitle('겨울학기 SR12 단어시험')
st().toggleRange({ passageId: 'f1-2', from: 0, to: 0, start: 0, end: 4, surface: p1.english.slice(0, 4) })
st().loadWordbook({ rows: linkedAll.rows, docTitle: 'SR12', keepPassages: true })
check('적어 둔 제목이 있으면 그 제목을 둔다', st().docTitle === '겨울학기 SR12 단어시험', st().docTitle)
check('고른 표제어 · 표가 밀려나면 보관한다', st().prevWork?.counts.rows === 4 && st().prevWork.counts.selections === 1 && st().selections.length === 0, JSON.stringify(st().prevWork?.counts))

// 지문이 든 파일은 예전처럼 파일의 지문으로 통째로 바꾼다
st().loadWordbook({ rows: sampleRows, passages: samplePassages, docTitle: '다른 작업' })
check('지문이 든 파일은 파일의 지문으로 바꾼다', st().passages.length === 1 && st().passages[0].id === 'p1' && st().sourceFiles.length === 0 && st().docTitle === '다른 작업')
st().reset()
st().dismissPrevWork()

/* 24. PART III 파생어 가드레일 ---------------------------------- */
console.log('\n[24] PART III 파생어 가드레일 — 보기와 정답의 끝 · 같은 방식 · 두 문항이 같은 유형')
const { suffixOf, derivationKind, kindLabel, sameEnding, affixOnly, answerKinds, forcedSameKind, derivativeGuard } = await import('../src/lib/quizRules.js')
const { guardPartIII, GUARD_RETRIES, QUIZ_PARTS: quizPartsList } = await import('../src/lib/quizClient.js')

check('어미 계열 — -ption · -ution 은 같은 -tion', suffixOf('assumption') === suffixOf('evolution') && suffixOf('decision') === '-tion 명사화')
check('어미 계열 — rhetorical 은 -ic 이 아니라 -al (archival 과 같다)', suffixOf('rhetorical') === suffixOf('archival') && suffixOf('rhetorical') === '-al 파생' && suffixOf('economic') === '-ic 형용사')
check('어미 계열 — -ment 는 -ent 보다 먼저', suffixOf('movement') === '-ment 명사화' && suffixOf('dependent') === '-ant 파생')
check('어미 계열 — -hood · -ship · -dom 은 서로 다르다', new Set([suffixOf('childhood'), suffixOf('friendship'), suffixOf('freedom')]).size === 3)
check('어미 계열 — 어근이 3자 미만이면 어미가 아니다', suffixOf('age') === '' && suffixOf('goal') === '')

check('파생 방식 — 붙이기', derivationKind('decide', 'decision') === '+-tion 명사화' && derivationKind('converge', 'convergence') === '+-ance 명사화' && derivationKind('strong', 'strength') === '+-th 명사화')
check('파생 방식 — 떼기 (묵음 e 는 눈감는다)', derivationKind('archival', 'archive') === '--al 파생' && derivationKind('rhetorical', 'rhetoric') === '--al 파생' && derivationKind('erosion', 'erode') === '--tion 명사화')
check('파생 방식 — 같은 낱말 · 빈 값은 빈 문자열', derivationKind('fail', 'fail') === '' && derivationKind('', 'x') === '')
check('파생 방식 — 사람이 읽는 말', kindLabel('--al 파생') === '-al 파생 떼기' && kindLabel('+-tion 명사화') === '-tion 명사화 붙이기' && kindLabel('') === '')

check('같은 끝 — 계열이 같다', sameEnding('assumption', 'perception') === '-tion 명사화' && sameEnding('truly', 'remarkably') === '-ly 부사화')
check('같은 끝 — 계열을 몰라도 끝 세 글자 이상이 같다', sameEnding('height', 'weight') === '-eight 로 끝남', sameEnding('height', 'weight'))
check('같은 끝 — 다르면 빈 문자열', sameEnding('decision', 'convergence') === '' && sameEnding('wisdom', 'archive') === '' && sameEnding('musician', 'epidemiologist') === '' && sameEnding('act', 'react') === '')
check('어미만 붙이거나 뗀 쌍', affixOnly('logical', 'logic') && affixOnly('structural', 'structure') && affixOnly('happy', 'happiness') && affixOnly('wise', 'wisdom'))
check('어간이 바뀌는 쌍은 아니다', !affixOnly('erosion', 'erode') && !affixOnly('angrily', 'anger') && !affixOnly('magnetically', 'magnetism') && !affixOnly('decide', 'decision'))

const dItem = (id, left, right, headword, answer) => ({ id, kind: 'derivative', left, right, headword, answer, hint: '' })
const guardOf = (...items) => derivativeGuard(items).map((g) => g.text)
check('가드 1 — B 와 정답의 끝이 같으면 걸린다', guardOf(dItem('a', 'assume', 'assumption', 'perceive', 'perception'))[0]?.includes('둘 다 -tion 명사화'), guardOf(dItem('a', 'assume', 'assumption', 'perceive', 'perception')).join())
check('가드 1 — -ly 끼리 · -al 끼리', guardOf(dItem('a', 'true', 'truly', 'remarkable', 'remarkably')).length === 1 && guardOf(dItem('a', 'nature', 'natural', 'culture', 'cultural')).length === 1)
check('가드 2 — 끝은 달라도 같은 어미를 뗀다', guardOf(dItem('a', 'logical', 'logic', 'structural', 'structure'))[0]?.includes('-al 파생 떼기'), guardOf(dItem('a', 'logical', 'logic', 'structural', 'structure')).join())
check('가드 2 — 어간이 바뀌는 쌍은 걸리지 않는다 (베껴도 안 풀린다)', guardOf(dItem('a', 'angrily', 'anger', 'magnetically', 'magnetism')).length === 0 && guardOf(dItem('a', 'failure', 'fail', 'erosion', 'erode')).length === 0)
check('가드 — 어미가 다르면 통과', guardOf(dItem('a', 'decide', 'decision', 'converge', 'convergence'), dItem('b', 'assume', 'assumption', 'leak', 'leakage')).length === 0)
check('가드 — -hood 와 -ship 은 다른 어미', guardOf(dItem('a', 'child', 'childhood', 'apprentice', 'apprenticeship')).length === 0)

// 완성반 Week 02 검수 16 · 17번 — 보기는 멀쩡한데 두 문항이 같은 유형
const w02 = [dItem('r1', 'wise', 'wisdom', 'archival', 'archive'), dItem('r2', 'strong', 'strength', 'rhetorical', 'rhetoric')]
const w02Guard = derivativeGuard(w02)
check('가드 3 — 두 문항이 같은 유형이면 걸린다 (Week 02 검수)', w02Guard.length === 1 && w02Guard[0].text.startsWith('16번 · 17번') && w02Guard[0].text.includes('-al 파생 떼기'), w02Guard.map((g) => g.text).join())
check('가드 3 — 검수가 낸 고침은 통과', guardOf(dItem('r1', 'wise', 'wisdom', 'archival', 'archive'), dItem('r2', 'decide', 'decision', 'converge', 'convergence')).length === 0)
check('가드 3 — 어간이 바뀌어도 같은 유형이다', guardOf(dItem('a', 'failure', 'fail', 'erosion', 'erode'), dItem('b', 'growth', 'grow', 'dissolution', 'dissolve')).length === 1)
check('가드 — 유의어 · 반의어 문항은 보지 않는다', derivativeGuard([{ id: 's', kind: 'synonym', left: 'hide', right: 'conceal', headword: 'reveal', answer: 'disclose' }]).length === 0)
// 문항 번호는 결과에서의 자리로 센다
check('가드 3 — 문항 번호는 결과의 자리', derivativeGuard([{ kind: 'synonym', headword: 'x', answer: 'y' }, ...w02])[0].text.startsWith('17번 · 18번'))

// 다시 만들면 풀리는지 — 후보가 그 방식뿐이면 다시 만들어도 같다
const onlyAl = { derivative: [{ id: 'r1', headword: 'archival', derivatives: ['archive (명)'] }, { id: 'r2', headword: 'rhetorical', derivatives: ['rhetoric (명)', 'rhetorically (부)'] }] }
const hasOther = { derivative: [{ id: 'r1', headword: 'archival', derivatives: ['archive (명)'] }, { id: 'r2', headword: 'rhetorical', derivatives: ['rhetoric (명)', 'rhetorician (명)'] }] }
check('후보가 같은 방식뿐이면 다시 만들어도 풀리지 않는다 (-ly 는 후보로 치지 않는다)', derivativeGuard(w02, onlyAl)[0].fixable === false)
check('다른 방식의 후보가 있으면 다시 만들어 풀 수 있다', derivativeGuard(w02, hasOther)[0].fixable === true)
check('재료를 모르면 풀 수 있다고 본다', w02Guard[0].fixable === true)
check('정답 후보의 파생 방식 — -ly 는 다른 후보가 있으면 뺀다', [...answerKinds('rhetorical', ['rhetoric (명)', 'rhetorically (부)'])].join() === '--al 파생' && [...answerKinds('inherent', ['inherently'])].join() === '+-ly 부사화')

// 배정 — 파생어 두 문항의 표제어를 같은 유형뿐인 말로 고르지 않는다
const dRow = (id, headword, derivs, extra = {}) => ({ id, headword, surface: headword, pos: '형', meaning: `뜻 ${id}`, sentence: `It is ${headword}.`, passageNo: 1, derivatives: derivs.map((word) => ({ word })), synonyms: [], antonyms: [], ...extra })
const alRows = [
  dRow('d1', 'archival', ['archive']),
  dRow('d2', 'rhetorical', ['rhetoric']),
  dRow('d3', 'structural', ['structure']),
  // 동사는 PART IV 가 먼저 가져가므로 형용사로 둔다
  dRow('d4', 'vital', ['vitality']),
]
const picked24 = allocate(alRows).parts.III.derivative.map((r) => r.headword)
check('배정 — 둘째 파생어 문항은 같은 유형뿐인 말을 건너뛴다', picked24.join() === 'archival,vital', picked24.join())
const onlySame = allocate(alRows.slice(0, 3)).parts.III.derivative.map((r) => r.headword)
check('배정 — 그런 말밖에 없으면 그대로 채운다 (문항 수가 먼저)', onlySame.join() === 'archival,rhetorical', onlySame.join())
let sameKindSeeds = 0
for (let seed = 1; seed <= 200; seed += 1) {
  const [a, b] = allocate(alRows, { seed }).parts.III.derivative
  if (forcedSameKind(answerKinds(a.headword, a.derivatives.map((d) => d.word)), answerKinds(b.headword, b.derivatives.map((d) => d.word)))) sameKindSeeds += 1
}
check('배정 — 섞어도 같은 유형 두 개가 나오지 않는다 (200번)', sameKindSeeds === 0, `${sameKindSeeds}번`)
const quizDeriv = plain.parts.III.derivative
check('배정 — 예전 단어장도 파생어 2개를 채운다', quizDeriv.length === 2 && plain.ok)

// 프롬프트 — 규칙과, 다시 만들 때 걸린 내용
const iiiBase = { derivative: [{ id: 'r1', headword: 'archival', pos: '형', meaning: '기록의', derivatives: ['archive (명)'] }], synonym: [], antonym: [] }
const iiiPlain = buildPartIIIPrompt(iiiBase)
check('PART III 프롬프트 — B 와 정답의 끝 · 같은 방식 · 두 문항 같은 유형을 금한다', iiiPlain.includes('B 와 정답(???)의 끝이 같으면 안 된다') && iiiPlain.includes('같은 방식이면 안 된다') && iiiPlain.includes('두 파생어 문항이 같은 유형이면 안 된다'))
check('PART III 프롬프트 — 처음 만들 때는 "다시 만드는 이유" 가 없다', !iiiPlain.includes('다시 만드는 이유'))
check('PART III 프롬프트 — 검수에 나온 낱말을 예로 쓰지 않는다', !/archive\b(?! \(명\))|rhetoric/.test(iiiPlain.replace('archival', '')))
const iiiRetry = buildPartIIIPrompt({ ...iiiBase, retry: [w02Guard[0].text] })
check('PART III 프롬프트 — 다시 만들 때 걸린 내용을 싣는다', iiiRetry.includes('## 다시 만드는 이유') && iiiRetry.includes('16번 · 17번 — 두 파생어 문항이 같은 유형'))

// 생성 — 걸리면 걸린 내용을 알려 다시 만들고, 가장 덜 걸린 것을 쓴다
const iiiResult = (derivs) => ({ items: [...derivs, { id: 's', kind: 'synonym', left: 'hide', right: 'conceal', headword: 'reveal', answer: 'disclose', hint: 'd', rivals: [] }] })
const badIII = iiiResult([dItem('r1', 'assume', 'assumption', 'perceive', 'perception'), dItem('r2', 'kind', 'kindness', 'leak', 'leakage')])
const goodIII = iiiResult([dItem('r1', 'modern', 'modernity', 'perceive', 'perception'), dItem('r2', 'kind', 'kindness', 'leak', 'leakage')])
const guardPayload = { derivative: [{ id: 'r1', headword: 'perceive', derivatives: ['perception (명)'] }, { id: 'r2', headword: 'leak', derivatives: ['leakage (명)'] }], synonym: [{ id: 's', synonyms: ['disclose'] }], antonym: [] }
const withFetch = async (answers, run) => {
  const sent = []
  const real = globalThis.fetch
  globalThis.fetch = async (_url, init) => {
    const body = JSON.parse(init.body)
    sent.push(body)
    const next = answers[Math.min(sent.length - 1, answers.length - 1)]
    if (next instanceof Error) throw next
    return { ok: true, status: 200, json: async () => ({ result: JSON.parse(JSON.stringify(next)), usage: { n: sent.length }, durationMs: sent.length }) }
  }
  try {
    return { out: await run(), sent }
  } finally {
    globalThis.fetch = real
  }
}
const firstOf = (r) => ({ result: JSON.parse(JSON.stringify(r)), usage: { n: 0 }, durationMs: 0 })

const fixed = await withFetch([goodIII], () => guardPartIII(firstOf(badIII), guardPayload, {}))
check('걸리면 다시 만든다 — 한 번에 풀리면 한 번만', fixed.sent.length === 1 && fixed.out.guardRetries === 1 && fixed.out.result.items[0].left === 'modern', `요청 ${fixed.sent.length}번`)
check('다시 만들 때 걸린 내용을 재료에 싣는다', fixed.sent[0].part === 'III' && fixed.sent[0].payload.retry?.[0].includes('둘 다 -tion 명사화') && fixed.sent[0].payload.derivative.length === 2)
check('고른 결과에 힌트를 입힌다', fixed.out.result.items[2].hint === 'd' && fixed.out.result.items[2].accepted?.[0] === 'disclose')

const clean = await withFetch([goodIII], () => guardPartIII(firstOf(goodIII), guardPayload, {}))
check('걸리지 않으면 다시 만들지 않는다', clean.sent.length === 0 && clean.out.guardRetries === 0)

const stubborn = await withFetch([badIII], () => guardPartIII(firstOf(badIII), guardPayload, {}))
check(`끝내 걸리면 ${GUARD_RETRIES}번까지만 다시 만들고 그 결과를 둔다`, stubborn.sent.length === GUARD_RETRIES && stubborn.out.guardRetries === GUARD_RETRIES && stubborn.out.result.items.length === 3)

const worse = iiiResult([dItem('r1', 'assume', 'assumption', 'perceive', 'perception'), dItem('r2', 'store', 'storage', 'leak', 'leakage')])
const keepBest = await withFetch([worse], () => guardPartIII(firstOf(badIII), guardPayload, {}))
check('다시 만든 것이 더 많이 걸리면 처음 것을 쓴다', keepBest.out.result.items[1].left === 'kind', keepBest.out.result.items[1].left)

const broken24 = await withFetch([new Error('timeout')], () => guardPartIII(firstOf(badIII), guardPayload, {}))
check('다시 만들다 실패하면 처음 것을 쓴다', broken24.out.result.items[0].answer === 'perception' && broken24.sent.length === 1)

const unfixable = await withFetch([goodIII], () => guardPartIII(firstOf(iiiResult(w02)), onlyAl, {}))
check('다시 만들어도 풀리지 않는 것만 남으면 다시 만들지 않는다', unfixable.sent.length === 0 && unfixable.out.guardRetries === 0)

// 검사 — 남은 것은 노란 줄로 짚는다
const iiiIssues = checkPart('III', iiiResult(w02), guardPayload)
check('검사 — 걸린 채 남으면 짚는다', iiiIssues.some((x) => x.includes('두 파생어 문항이 같은 유형')), iiiIssues.join(' · '))

// 생성 흐름 — PART III 만 다시 만들 때도 가드를 거친다
const made24 = await withFetch([badIII, goodIII], () => generateQuizParts({ parts: plain.parts, model: 'm', effort: 'e', only: ['III'] }))
const madeIII = made24.out.byPart.III
check('생성 — 처음 결과가 걸리면 다시 만든 결과가 저장된다', made24.sent.length === 2 && madeIII.guardRetries === 1 && madeIII.result.items[0].left === 'modern' && !madeIII.issues.some((x) => x.includes('둘 다')), madeIII.issues.join(' · '))

/* 25. 실력반 Week 01 검수 — 조어 · PART I 유의어 겹침 · PART IV 형태 근거 ---- */
console.log('\n[25] 실력반 Week 01 검수 — 하이픈 조어는 II · VI 에서 미루고, PART I 은 뜻이 좁혀지는 말부터, PART IV 해설에 형태 근거')
const { isHyphenCompound, rivalSynonyms, formNameFits, formNote, partFourNotes, VERB_FORM_NAMES } = await import('../src/lib/quizRules.js')
const { buildPartIVFormPrompt } = await import('../server/quizPrompts.js')
const { buildAnswerDoc } = await import('../src/lib/exportDocx.js')
const { Packer } = await import('docx')

// (1) 하이픈으로 이은 조어
check('하이픈으로 이은 말을 알아본다', ['feast-of-digits', 'disciplinarian-in-chief', 'self-correcting', 'surface-to-volume ratio'].every(isHyphenCompound))
check('낱말 사이가 아닌 하이픈 · 하이픈 없는 말은 아니다', !['end up -ing', 'spend time (in) -ing', 'opportunity cost', 'plating', ''].some(isHyphenCompound))
const wRow = (id, headword, pos, synonyms = [], extra = {}) => ({ id, headword, surface: headword, pos, meaning: `뜻 ${id}`, sentence: `Here is ${headword} again.`, passageNo: 1, derivatives: [], synonyms: synonyms.map((word) => ({ word })), antonyms: [], ...extra })
const plainAdj = (i) => wRow(`a${i}`, stemOf(200 + i), '형')
const plainNoun = (i) => wRow(`n${i}`, stemOf(300 + i), '명')
// 하이픈 낱말을 단어장 맨 앞에 둔다 — 미루지 않으면 II · VI 가 이것부터 집는다
const coined = [wRow('h1', 'self-correcting', '형'), wRow('h2', 'feast-of-digits', '명'), wRow('h3', 'difficult-to-interpret', '형')]
const allocHy = allocate([...coined, ...[1, 2, 3, 4, 5, 6, 7, 8].map(plainAdj), ...[1, 2, 3, 4, 5, 6, 7, 8].map(plainNoun)])
check('PART II 는 하이픈 조어를 미룬다', allocHy.parts.II.length === 5 && !allocHy.parts.II.some((r) => isHyphenCompound(r.headword)), allocHy.parts.II.map((r) => r.headword).join())
check('PART VI 도 하이픈 조어를 미룬다', allocHy.parts.VI.length === 5 && !allocHy.parts.VI.some((r) => isHyphenCompound(r.headword)), allocHy.parts.VI.map((r) => r.headword).join())
check('미룬 말은 버려지지 않는다 — PART I 에 쓰인다', coined.every((c) => allocHy.parts.I.some((r) => r.id === c.id)), allocHy.parts.I.map((r) => r.headword).join())
const scarce = allocate([...coined, ...[1, 2, 3].map(plainAdj)])
check('다른 말이 모자라면 하이픈 낱말로 채운다 (문항 수가 먼저)', scarce.parts.II.length === 5 && scarce.parts.II.slice(0, 3).every((r) => !isHyphenCompound(r.headword)) && scarce.parts.II.slice(3).every((r) => isHyphenCompound(r.headword)), scarce.parts.II.map((r) => r.headword).join())
let hySeeds = 0
for (let seed = 1; seed <= 100; seed += 1) {
  const a = allocate([...coined, ...[1, 2, 3, 4, 5, 6, 7, 8].map(plainAdj), ...[1, 2, 3, 4, 5, 6, 7, 8].map(plainNoun)], { seed })
  if ([...a.parts.II, ...a.parts.VI].some((r) => isHyphenCompound(r.headword))) hySeeds += 1
}
check('섞어도 II · VI 에 하이픈 조어가 들지 않는다 (100번)', hySeeds === 0, `${hySeeds}번`)

// (2) PART I — 단어장 유의어가 같은 낱말 수로 들어맞는 말은 뒤로
const syn = (headword, ...words) => rivalSynonyms({ headword, synonyms: words.map((word) => ({ word })) })
check('낱말 수가 같은 유의어를 센다', syn('dish dirt', 'spread gossip', 'spread rumors') === 2 && syn('factor in', 'account for', 'include') === 1 && syn('mortgage', 'pledge') === 1)
check('낱말 수가 다르거나 유의어가 없으면 0', syn('capitalize on', 'take advantage of', 'make the most of') === 0 && syn('opportunity cost') === 0 && syn('interlocutor', 'conversation partner') === 0)
// 앞의 채움 줄들이 III(유의어 1) · V(유의어 2개짜리 5) · VI(어구 아닌 말 5)를 먼저 채워, PART I 후보만 남긴다
const fillers25 = [
  ...[1, 2, 3, 4, 5, 6].map((i) => wRow(`v${i}`, stemOf(400 + i), '명', ['alpha', 'beta'])),
  ...[1, 2, 3, 4, 5].map((i) => wRow(`s${i}`, stemOf(500 + i), '명', ['gamma', 'delta'])),
]
const oneRows = [
  wRow('p1', 'dish dirt', '구', ['spread gossip', 'spread rumors']),
  wRow('p2', 'capitalize on', '구', ['take advantage of', 'make the most of']),
  wRow('p3', 'opportunity cost', '구'),
  wRow('p4', 'factor in', '구', ['account for', 'include']),
  wRow('p5', 'carry a tune', '구', ['sing in tune', 'hold a tune']),
  wRow('p6', 'go to show', '구', ['demonstrate', 'prove']),
  wRow('w1', 'mortgage', '명', ['pledge']),
  wRow('w2', 'prompting', '명', ['lead', 'drive']),
  wRow('w3', 'overlord', '명', ['ruler', 'master']),
  wRow('w4', 'interplay', '명'),
  wRow('w5', 'interlocutor', '명', ['conversation partner']),
]
const allocOne = allocate([...fillers25, ...oneRows])
const oneIds = allocOne.parts.I.map((r) => r.id).join()
check('PART I — 어구 넷도 좁혀지는 것부터 (유의어 없음 → 낱말 수 다른 유의어 → 같은 유의어 하나)', oneIds.startsWith('p3,p2,p6,p4'), oneIds)
check('PART I — 남은 자리도 같은 순서, 낱말 수 같은 유의어가 둘인 말은 맨 뒤', oneIds === 'p3,p2,p6,p4,w4,w5,w1,p1,p5,w2', oneIds)
const roomy = allocate([...fillers25, ...oneRows, ...[1, 2, 3].map((i) => wRow(`x${i}`, stemOf(600 + i), '명'))])
check('PART I — 좁혀지는 말이 넉넉하면 유의어가 겹치는 말은 들지 않는다', roomy.parts.I.length === 10 && !roomy.parts.I.some((r) => rivalSynonyms(r) >= 2), roomy.parts.I.map((r) => r.headword).join())
check('PART I — 모자라면 겹치는 말로도 10문항을 채운다', allocOne.parts.I.length === 10 && allocOne.parts.I.filter((r) => rivalSynonyms(r) >= 2).length === 3)

// (3) PART IV 해설 — 형태 근거
const ivRows25 = [
  { id: 'v1', headword: 'suppress', surface: 'suppresses', pos: '동', sentence: 'Blue light suppresses the production of melatonin.', passageNo: 1, passageLabel: 'W1-1' },
  { id: 'v2', headword: 'gargle', surface: 'gargle', pos: '동', sentence: 'Then, gargle with water to clean your tongue.', passageNo: 1, passageLabel: 'W1-2' },
  { id: 'v3', headword: 'craft', surface: 'crafted', pos: '동', sentence: 'What seemed like a priority when the agenda was crafted is not the priority now.', passageNo: 1, passageLabel: 'W1-3' },
]
const ivParts = { ...plain.parts, IV: ivRows25 }
const ivPayload = payloadsOf(ivParts).IV
check('PART IV 재료 — 빈칸 문장 · 정답 · 원형', ivPayload.items.length === 3 && ivPayload.items[0].id === 'v1' && ivPayload.items[0].no === 21 &&
  ivPayload.items[0].sentence === 'Blue light _______________ the production of melatonin.' && ivPayload.items[0].answer === 'suppresses' && ivPayload.items[0].base === 'suppress', JSON.stringify(ivPayload.items[0]))
const ivPrompt = buildPartIVFormPrompt(ivPayload)
check('PART IV 프롬프트 — 문항 · 형태 이름 · 근거의 예', ivPrompt.includes('id=v1') && ivPrompt.includes('정답: suppresses') && VERB_FORM_NAMES.every((n) => ivPrompt.includes(n)) && ivPrompt.includes('조동사 can 뒤') && ivPrompt.includes('"basis"'))
check('PART IV 프롬프트 — "문맥상" 으로 때우지 말라고 한다', ivPrompt.includes('"문맥상"'))
const ivGood = { items: [
  { id: 'v1', form: '3인칭 단수 현재', basis: '주어 Blue light 가 단수' },
  { id: 'v2', form: '동사원형', basis: '명령문' },
  { id: 'v3', form: '과거분사', basis: 'be동사 was 뒤 수동태' },
] }
check('PART IV 검사 — 형태 이름이 정답 글자와 맞으면 통과', checkPart('IV', ivGood, ivPayload).length === 0, checkPart('IV', ivGood, ivPayload).join(' · '))
const ivWrong = { items: [{ ...ivGood.items[0], form: '과거형' }, ivGood.items[1], ivGood.items[2]] }
check('PART IV 검사 — 정답 글자와 어긋난 형태 이름을 짚는다 (suppresses 를 과거형)', checkPart('IV', ivWrong, ivPayload).some((x) => x.includes('21번 suppresses') && x.includes('맞지 않음')))
check('PART IV 검사 — 빠진 문항 · 빈 근거 · 모르는 이름', checkPart('IV', { items: [{ id: 'v1', form: '3인칭 단수 현재', basis: '' }, { id: 'v2', form: '가정법', basis: 'x' }] }, ivPayload).join(' · ').match(/근거\)가 비었음.*모르는 형태 이름\(가정법\).*23번 crafted — 형태 근거가 없음/) !== null,
  checkPart('IV', { items: [{ id: 'v1', form: '3인칭 단수 현재', basis: '' }, { id: 'v2', form: '가정법', basis: 'x' }] }, ivPayload).join(' · '))
check('형태 이름 견주기 — 글자로 가른 형태마다', formNameFits('third', '3인칭 단수 현재') && !formNameFits('third', '현재형') && formNameFits('ed', '과거분사') && formNameFits('ing', '동명사') &&
  !formNameFits('ing', '과거분사') && formNameFits('base', '현재형') && formNameFits('irregular', '과거형') && formNameFits('irregular', '과거분사'))
check('형태 근거 한 줄', formNote(ivGood.items[0]) === '3인칭 단수 현재 (주어 Blue light 가 단수)' && formNote({ form: '동명사' }) === '동명사' && formNote({ basis: 'x' }) === '')
check('문항별 형태 근거', JSON.stringify(partFourNotes(ivGood)) === JSON.stringify({ v1: '3인칭 단수 현재 (주어 Blue light 가 단수)', v2: '동사원형 (명령문)', v3: '과거분사 (be동사 was 뒤 수동태)' }) && Object.keys(partFourNotes(null)).length === 0)

// 정답해설 — 형태 줄
const { buildPartIV: buildIV25 } = await import('../src/lib/quizBuild.js')
const ivBuilt = buildIV25(ivRows25)
const docTextOf = async (gen) => {
  const doc = buildAnswerDoc({ title: '점검', head: {}, partI: [], partINotes: [], partIV: ivBuilt, partIVTexts: ivBuilt.items.map((it) => it.sentence), gen })
  return (await mammoth.extractRawText({ buffer: await Packer.toBuffer(doc) })).value.replace(/\s+/g, ' ')
}
const withForms = await docTextOf({ byPart: { IV: { result: ivGood } }, choices: {} })
check('정답해설 — PART IV 에 형태 근거가 실린다', withForms.includes('형태 3인칭 단수 현재 (주어 Blue light 가 단수)') && withForms.includes('형태 과거분사 (be동사 was 뒤 수동태)'), withForms.slice(withForms.indexOf('PART IV'), withForms.indexOf('PART IV') + 160))
const noForms = await docTextOf({ byPart: {}, choices: {} })
check('정답해설 — 형태 근거 없이 만든 시험지는 형태 줄이 빠진다 (문항 · 출처는 그대로)', noForms.includes('suppresses (suppress) 문항 Blue light') && !noForms.includes('(suppress) 형태') && noForms.includes('출처 W1-1'), noForms.slice(noForms.indexOf('PART IV'), noForms.indexOf('PART IV') + 110))

// 생성 — 형태 근거는 다른 PART 와 함께, 또는 따로 만든다
check('AI 를 부르는 PART 에 IV 가 든다', QUIZ_PARTS25().join() === 'I,II,III,IV,V,VI')
const ivOnly = await withFetch([ivGood], () => generateQuizParts({ parts: ivParts, model: 'm', effort: 'e', only: ['IV'], previous: { byPart: { II: { result: { definitions: [] }, issues: [] } }, payloads: payloadsOf(ivParts) } }))
check('생성 — 형태 근거만 따로 만들어도 다른 PART 는 그대로', ivOnly.sent.length === 1 && ivOnly.sent[0].part === 'IV' && ivOnly.sent[0].payload.items.length === 3 &&
  ivOnly.out.byPart.IV.result.items.length === 3 && ivOnly.out.byPart.IV.issues.length === 0 && Boolean(ivOnly.out.byPart.II), ivOnly.out.byPart.IV.issues.join(' · '))
function QUIZ_PARTS25() {
  return quizPartsList
}

/* 26. 단어시험 생성 규칙 보강 (2026-11-28) -------------------------- */
console.log('\n[26] 생성 규칙 보강 아홉 가지 — 80줄 · 100줄 단어장으로')
const { alignPartV } = await import('../src/lib/quizClient.js')
const { NO_REASON } = await import('../src/lib/exportDocx.js')

// 실제 단어장의 지문 크기 — 실력반은 80줄 · 지문 15개, 완성반은 100줄 · 지문 24개 (지문마다 표제어 1~8개)
const PASSAGE_SIZES = {
  80: [5, 7, 8, 5, 5, 4, 4, 5, 5, 6, 5, 4, 6, 5, 6],
  100: [4, 3, 2, 8, 3, 6, 3, 3, 1, 7, 3, 5, 5, 4, 6, 2, 4, 3, 4, 3, 6, 4, 7, 4],
}
const POS_CYCLE = ['명', '동', '형', '명', '구', '부', '명', '동', '형', '명', '명', '동', '형', '구', '명', '부', '명', '동', '형', '구']
// stemOf 는 676 을 넘으면 글자가 아닌 것이 섞인다 — 이 단어장은 따로 만든 말(vex..k)을 쓴다
const bookStem = (i) => `vex${String.fromCharCode(97 + (i % 26))}${String.fromCharCode(97 + Math.floor(i / 26))}k`
/**
 * n 줄짜리 단어장. 지문 번호는 줄을 차례로 채운다 (지문마다 품사가 섞인다).
 * - 어구 셋 가운데 둘은 자리 말이 든 표제어다 (hold one's … · … oneself) — 지문에는 채워진 형태로 나온다
 * - 파생어는 네 줄마다 없음 · 다른 어미 하나 · -ly 부사뿐 · -ly 부사와 다른 어미
 * - 유의어는 세 줄마다 둘 · 하나 · 없음, 반의어는 네 줄마다 하나
 */
const bookOf = (n) => {
  const passageOfRow = PASSAGE_SIZES[n].flatMap((size, p) => Array.from({ length: size }, () => p + 1))
  let phrases = 0
  return Array.from({ length: n }, (_, i) => {
    const stem = bookStem(i)
    const pos = POS_CYCLE[i % POS_CYCLE.length]
    let headword = stem
    let surface = stem
    if (pos === '동') surface = VERB_FORMS[i % 5](stem)
    if (pos === '구') {
      const kind = (phrases += 1) % 3
      ;[headword, surface] = kind === 1 ? [`hold one's ${stem}`, `hold their ${stem}`] : kind === 2 ? [`${stem} oneself`, `${stem} themselves`] : [`${stem} up`, `${stem} up`]
    }
    return {
      id: `b${i}`,
      headword,
      surface,
      pos,
      meaning: `뜻${i}`,
      sentence: `They ${pos === '구' ? '' : 'saw '}${surface} there.`,
      passageNo: passageOfRow[i],
      passageLabel: `W-${passageOfRow[i]}`,
      derivatives:
        pos === '구'
          ? []
          : [[{ word: `${stem}ness`, pos: '명' }], [{ word: `${stem}ly`, pos: '부' }], [{ word: `${stem}ly`, pos: '부' }, { word: `${stem}ity`, pos: '명' }], []][i % 4],
      // 자음으로 끝나게 둔다 — -as 로 끝나는 말은 복수 s 를 떼지 않아(atlas) 굴절형 점검에 쓸 수 없다
      synonyms: [[{ word: `${stem}alf` }, { word: `${stem}bet` }], [{ word: `${stem}gam` }], []][i % 3],
      antonyms: i % 4 === 0 ? [{ word: `${stem}anti`, confidence: 4 }] : [],
    }
  })
}
const BOOKS = [80, 100].map((n) => ({ n, book: bookOf(n) }))
check('점검용 단어장 — 80줄 · 100줄, 지문 15개 · 24개', BOOKS.map(({ book }) => `${book.length}/${new Set(book.map((r) => r.passageNo)).size}`).join() === '80/15,100/24')
check('점검용 단어장 — 표제어가 서로 겹치지 않는다', BOOKS.every(({ book }) => new Set(book.map((r) => r.headword)).size === book.length))

/**
 * 재료(payload.V)로 AI 가 낼 법한 PART V. 정답은 표제어와 단어장 유의어, 오답은 만든 말이고 이유에 그 선지를 적어 둔다.
 * 정답 개수는 3 · 2 · 2 · 2 · 1, 선지는 문항마다 다른 자리에서 시작한다.
 */
const fakeV = (payload) => ({
  items: payload.items.map((it, q) => {
    const right = [it.headword, ...it.synonyms].slice(0, [3, 2, 2, 2, 1][q % 5])
    const wrong = Array.from({ length: 5 - right.length }, (_, k) => `mis${'abcd'[k]}${it.headword.replace(/[^a-z]/g, '')}`)
    // 근접 오답은 1개, 정답이 1개인 문항은 2개 (버리는 오답은 많아야 2개)
    const all = [...wrong.map((word, k) => ({ word, role: k < (right.length === 1 ? 2 : 1) ? '근접' : '버림' })), ...right.map((word) => ({ word, role: '정답' }))]
    const turned = [...all.slice(q % 5), ...all.slice(0, q % 5)]
    return {
      id: it.id,
      sentence: `Sentence ${q} ${'word '.repeat(24)}_______________ here.`,
      choices: turned.map((c) => c.word),
      answers: turned.map((c, k) => (c.role === '정답' ? k + 1 : 0)).filter(Boolean),
      roles: turned.map((c) => c.role),
      reasons: turned.map((c) => (c.role === '정답' ? '' : `이유 ${c.word}`)),
      hard: q === 0,
      clues: ['x', 'y'],
      translation: '해석',
    }
  }),
})
/** 정답해설 문서의 글 — PART V 만 넣어 만든다 */
const answerDocText = async (data) => {
  const doc = buildAnswerDoc({ title: '점검', head: {}, partI: [], partINotes: [], partIV: { items: [] }, partIVTexts: [], gen: { byPart: {}, choices: {} }, ...data })
  return (await mammoth.extractRawText({ buffer: await Packer.toBuffer(doc) })).value.replace(/\s+/g, ' ')
}

// (1) PART V — 정답이 아닌 선지마다 틀린 이유
check('(1) 프롬프트 — 오답은 하나도 빠짐없이 이유, 칸 수는 선지와 같게', buildPartVPrompt(payloadsOf(plain.parts).V).includes('하나도 빠짐없이') && buildPartVPrompt(payloadsOf(plain.parts).V).includes('칸 수가 같다'))
check('(1) 정답해설 — 이유를 받지 않던 예전 결과는 오답 줄을 만들지 않는다 (wrongWhy 한 줄을 쓴다)', wrongReasons({ choices: ['a', 'b'], answers: [1], wrongWhy: '옛 설명' }) === '')
for (const { n, book } of BOOKS) {
  const a = allocate(book, { seed: n })
  const payload = payloadsOf(a.parts).V
  check(`${n}줄 — 35문항을 채운다`, a.ok && picked(a).length === 35, JSON.stringify(a.shortages))

  // AI 가 이유 칸 하나를 빼고 보낸 문항 — 끝자리 오답의 이유가 없다
  const short = fakeV(payload)
  const victim = short.items.find((it) => !it.answers.includes(5))
  const lost = victim.choices[4]
  victim.reasons = victim.reasons.slice(0, 4)
  const ownReason = (it) => it.choices.every((c, k) => it.reasons[k] === (it.answers.includes(k + 1) || c === lost ? '' : `이유 ${c}`))
  // 칸을 맞추지 않으면 그 문항은 이유가 선지를 따라가지 못한다 (고치기 전)
  const unaligned = [1, 2, 3].map((s) => arrangePartV(JSON.parse(JSON.stringify(short)), rng(n + s)).items.find((it) => it.id === victim.id))
  check(`${n}줄 (1) 칸 수를 맞추지 않고 섞으면 이유가 남의 선지에 붙는다`, unaligned.some((it) => !ownReason(it)))
  const arranged = arrangePartV(alignPartV(short), rng(n)).items
  check(`${n}줄 (1) 칸 수를 맞춘 뒤 섞으면 이유가 제 선지를 따라간다`, arranged.every(ownReason) && arranged.every((it) => it.reasons.length === 5 && it.roles.length === 5))
  const issues = checkPart('V', { items: arranged }, payload)
  check(`${n}줄 (1) 이유가 빈 오답을 검사가 짚는다`, issues.filter((x) => x.includes('틀린 이유가 없는 오답')).length === 1 && issues.some((x) => x.endsWith(`틀린 이유가 없는 오답: ${lost}`)), issues.join(' · '))
  const moved = arranged.find((it) => it.id === victim.id)
  check(`${n}줄 (1) 정답해설 오답 줄 — 정답이 아닌 선지가 모두 나오고, 빈 이유는 드러난다`,
    arranged.every((it) => it.choices.every((c, k) => it.answers.includes(k + 1) !== wrongReasons(it).includes(`${'①②③④⑤'[k]} ${c} — `))) &&
      wrongReasons(moved).includes(`${lost} — ${NO_REASON}`) && arranged.filter((it) => wrongReasons(it).includes(NO_REASON)).length === 1,
    wrongReasons(moved))
  const docText = await answerDocText({ gen: { byPart: { V: { result: { items: arranged } } }, choices: {} } })
  check(`${n}줄 (1) 정답해설 문서에도 오답 ${arranged.reduce((s, it) => s + 5 - it.answers.length, 0)}개가 모두 실린다`,
    arranged.every((it) => it.choices.every((c, k) => it.answers.includes(k + 1) || docText.includes(`${'①②③④⑤'[k]} ${c} — `))) && docText.includes(`${lost} — ${NO_REASON}`))

  // 생성 흐름 — 받은 결과의 칸 수를 맞춘 뒤 섞어 저장하고, 빈 이유를 검사에 올린다
  const flow = await withFetch([short, { items: [] }], () => generateQuizParts({ parts: a.parts, model: 'm', effort: 'e', only: ['V'] }))
  const made26 = flow.out.byPart.V
  check(`${n}줄 (1) 생성 — 이유가 선지를 따라가 저장되고 빈 이유가 검사에 뜬다`, made26.result.items.every(ownReason) && made26.issues.some((x) => x.endsWith(`틀린 이유가 없는 오답: ${lost}`)), made26.issues.join(' · '))
}

// (2) PART V — 그 표제어의 단어장 유의어는 오답으로 쓰지 않는다
const taughtIssues = (result, payload) => checkPart('V', result, payload).filter((x) => x.includes('단어장 유의어'))
for (const { n, book } of BOOKS) {
  const a = allocate(book, { seed: n })
  const payload = payloadsOf(a.parts).V
  const prompt2 = buildPartVPrompt(payload)
  check(`${n}줄 (2) 프롬프트 — 문항마다 "오답으로 쓰지 말 말" 에 그 표제어의 단어장 유의어`,
    payload.items.length === 5 && payload.items.every((it) => it.synonyms.length >= 2 && prompt2.includes(`오답으로 쓰지 말 말: ${it.synonyms.join(', ')}`)) && prompt2.includes('단어장 유의어를 오답으로 쓰지 마라'))
  const clean = arrangePartV(alignPartV(fakeV(payload)), rng(n))
  check(`${n}줄 (2) 유의어를 정답으로만 쓴 시험지는 걸리지 않는다`, taughtIssues(clean, payload).length === 0, taughtIssues(clean, payload).join(' · '))
  // 정답이 둘인 문항은 둘째 유의어가 남는다 — 그 말(굴절형)을 오답 자리에 넣은 응답
  const tainted = fakeV(payload)
  const at = tainted.items.findIndex((it) => it.answers.length === 2)
  const source = payload.items[at]
  const wrongAt = tainted.items[at].roles.indexOf('버림')
  tainted.items[at].choices[wrongAt] = `${source.synonyms[1]}s`
  const hit = taughtIssues(arrangePartV(alignPartV(tainted), rng(n)), payload)
  check(`${n}줄 (2) 단어장 유의어(굴절형)를 오답으로 쓰면 짚는다`, hit.length === 1 && hit[0].includes(`오답 ${source.synonyms[1]}s`) && hit[0].includes(`${source.headword} 의 단어장 유의어`), hit.join(' · '))
  check(`${n}줄 (2) 재료가 없으면 건너뛴다`, taughtIssues(tainted).length === 0)
  const noSyn = { items: payload.items.map((it) => ({ ...it, synonyms: [] })) }
  check(`${n}줄 (2) 유의어 칸이 빈 표제어는 건너뛴다 — 프롬프트 줄도 없다`, taughtIssues(tainted, noSyn).length === 0 && !buildPartVPrompt(noSyn).includes('오답으로 쓰지 말 말:'))
}

// (3) PART V — 정답이 1개인 문항은 버리는 오답을 많아야 2개 (3개면 지우고 남은 둘에서 고르는 2지선다)
const roleIssues = (result, payload) => checkPart('V', result, payload).filter((x) => /버리는 오답이|근접 오답이/.test(x))
const countRole = (it, role) => it.roles.filter((r) => r === role).length
/** 그 문항의 표시 가운데 from 하나를 to 로 바꾼 사본 */
const reRole = (result, pick, from, to) => {
  const copy = JSON.parse(JSON.stringify(result))
  const it = copy.items.find(pick)
  it.roles[it.roles.indexOf(from)] = to
  return copy
}
for (const { n, book } of BOOKS) {
  const payload = payloadsOf(allocate(book, { seed: n }).parts).V
  const prompt3 = buildPartVPrompt(payload)
  check(`${n}줄 (3) 프롬프트 — 정답 1개 문항은 버림 많아야 2개 · 근접 2개 이상`,
    prompt3.includes('정답이 1개인 문항은 버리는 오답을 많아야 2개로 한다') && prompt3.includes('정답이 1개인 문항은 2개 이상') && prompt3.includes('2지선다'))
  const made3 = fakeV(payload)
  const single = (it) => it.answers.length === 1
  const double = (it) => it.answers.length === 2
  check(`${n}줄 (3) 정답 1개 문항이 버림 2 · 근접 2 면 걸리지 않는다`,
    made3.items.filter(single).length === 1 && made3.items.filter(single).every((it) => countRole(it, '버림') === 2 && countRole(it, '근접') === 2) && roleIssues(made3, payload).length === 0,
    roleIssues(made3, payload).join(' · '))
  const threeDropped = roleIssues(reRole(made3, single, '근접', '버림'), payload)
  check(`${n}줄 (3) 정답 1개 문항의 버림이 3개면 짚는다`, threeDropped.length === 1 && threeDropped[0].includes('정답이 1개인데 버리는 오답이 3개'), threeDropped.join(' · '))
  check(`${n}줄 (3) 정답 1개 문항은 버림 1 · 근접 3 도 된다`, roleIssues(reRole(made3, single, '버림', '근접'), payload).length === 0)
  const twoNear26 = roleIssues(reRole(made3, double, '버림', '근접'), payload)
  check(`${n}줄 (3) 정답이 2~3개인 문항은 그대로 근접 1개 — 2개면 짚는다`, twoNear26.length === 1 && twoNear26[0].includes('근접 오답이 2개'), twoNear26.join(' · '))
}

// (4) PART I 채점 참고 — 자리 말이 든 표제어는 지문에 나온 형태도 정답
const { hasSlot, passageForm } = await import('../src/lib/quizRules.js')
const { buildPartI: buildI26 } = await import('../src/lib/quizBuild.js')
const formOf = (headword, sentence, surface) => passageForm({ headword, sentence, surface: surface ?? headword })
check('(4) 자리 말을 알아본다', ["at one's disposal", 'pride oneself on', 'set A apart', "get on someone's nerves", 'too 형용사 to 동사원형'].every(hasSlot))
check('(4) 자리 말이 아니다 — 관사 a · 보통 어구', !['a far cry from', 'one after another', 'end up -ing', 'opportunity cost', ''].some(hasSlot))
check('(4) 소유격 자리 — 대명사', formOf("at one's disposal", 'She had every tool at her disposal.') === 'at her disposal', formOf("at one's disposal", 'She had every tool at her disposal.'))
check('(4) 불규칙 변화(get · got)는 못 찾는다 — 못 찾으면 넣지 않는다', formOf("get on someone's nerves", "The noise got on Mina's nerves.") === '' && formOf("get on someone's nerves", "The noise gets on Mina's nerves.") === "gets on Mina's nerves")
check("(4) 소유격 자리 — 's 로 끝나는 말", formOf("at one's disposal", "They put a car at the visitor's disposal.") === "at the visitor's disposal" || formOf("at one's disposal", "They put a car at Mina's disposal.") === "at Mina's disposal", formOf("at one's disposal", "They put a car at Mina's disposal."))
check('(4) 재귀대명사 자리 · 굴절형', formOf('pride oneself on', 'He prides himself on his cooking.') === 'prides himself on', formOf('pride oneself on', 'He prides himself on his cooking.'))
check('(4) 묵음 e 동사의 굴절형도 찾는다 (prided · depriving)',
  formOf('pride oneself on', 'They prided themselves on it.') === 'prided themselves on' && formOf('deprive oneself of', 'People keep depriving themselves of sleep.') === 'depriving themselves of',
  formOf('deprive oneself of', 'People keep depriving themselves of sleep.'))
check('(4) 가운데 낀 "아무 말" 자리는 여러 낱말도 채운다', formOf('set A apart', 'Its colors set the old bridge apart from the rest.') === 'set the old bridge apart', formOf('set A apart', 'Its colors set the old bridge apart from the rest.'))
check('(4) 끝이 "아무 말" 자리면 찾지 않는다 — 고를 때 저장한 형태가 있으면 그것을 쓴다',
  formOf('regard A as B', 'They regard him as a hero.') === '' && formOf('regard A as B', 'They regard him as a hero.', 'regard him as a hero') === 'regard him as a hero')
check('(4) 지문 형태가 표제어와 같거나, 출처 문장에 없거나, 출처 문장이 비면 넣지 않는다',
  formOf("at one's disposal", "Use what is at one's disposal.") === '' && formOf("at one's disposal", 'Nothing here.') === '' && formOf("at one's disposal", '') === '')
check('(4) 자리 말이 없는 표제어는 넣지 않는다 (굴절형이어도)', formOf('immerse', 'She was immersed in it.', 'immersed') === '')
for (const { n, book } of BOOKS) {
  const slotRows = book.filter((r) => hasSlot(r.headword))
  check(`${n}줄 (4) 자리 말이 든 표제어 ${slotRows.length}개 — 지문 형태를 모두 찾는다`, slotRows.length >= 6 && slotRows.every((r) => passageForm(r) === r.surface), slotRows.map((r) => `${r.headword}→${passageForm(r)}`).slice(0, 2).join(' · '))
  // 숨김 시트가 빠진 단어장 — 지문 속 형태(surface)가 표제어와 같다. 출처 문장에서 자리 말을 채워 찾는다
  check(`${n}줄 (4) 고를 때 저장한 형태가 없어도 출처 문장에서 찾는다`, slotRows.every((r) => passageForm({ ...r, surface: r.headword }) === r.surface))
  check(`${n}줄 (4) 출처 문장이 없는 줄은 건너뛴다`, slotRows.every((r) => passageForm({ ...r, sentence: '' }) === ''))
  check(`${n}줄 (4) 자리 말이 없는 표제어 ${book.length - slotRows.length}개는 넣지 않는다`, book.filter((r) => !hasSlot(r.headword)).every((r) => passageForm(r) === ''))
  // 섞어 배정한 PART I 에 자리 말 표제어가 든 시험지를 고른다
  const seed4 = [1, 2, 3, 4, 5, 6, 7, 8, 9].find((s) => allocate(book, { seed: s }).parts.I.some((r) => hasSlot(r.headword)))
  const partI4 = buildI26(allocate(book, { seed: seed4 }).parts.I)
  const withForm = partI4.filter((q) => q.original)
  check(`${n}줄 (4) PART I 문항에 지문 형태가 실린다 (자리 말 표제어 ${withForm.length}개)`, withForm.length >= 1 && partI4.every((q) => Boolean(q.original) === hasSlot(q.answer)), withForm.map((q) => `${q.no} ${q.answer}→${q.original}`).join(' · '))
  const text4 = await answerDocText({ partI: partI4 })
  check(`${n}줄 (4) 정답해설 채점 참고 — "○○(지문 원문)도 정답"`, text4.includes('채점 참고') && withForm.every((q) => text4.includes(`${q.no}. ${q.answer} ${q.original}(지문 원문)도 정답`)), text4.slice(text4.indexOf('채점 참고'), text4.indexOf('채점 참고') + 120))
  const none4 = await answerDocText({ partI: partI4.filter((q) => !q.original) })
  check(`${n}줄 (4) 자리 말 표제어가 없으면 채점 참고도 없다`, !none4.includes('채점 참고') && !none4.includes('지문 원문'))
}

// (5) PART III — 단어장 파생어가 -ly 부사뿐인 표제어는 파생어 문항에서 미룬다
const { onlyLyAdverbs } = await import('../src/lib/quizRules.js')
const lyRow = (...derivatives) => onlyLyAdverbs({ derivatives: derivatives.map(([word, pos]) => ({ word, pos })) })
check('(5) -ly 부사뿐인 표제어를 알아본다', lyRow(['subsequently', '부']) && lyRow(['readily', '부'], ['steadily', '부']) && lyRow(['merely']))
check('(5) 다른 어미가 하나라도 있거나, -ly 로 끝나도 부사가 아니거나, 파생어가 없으면 아니다',
  !lyRow(['subsequently', '부'], ['subsequence', '명']) && !lyRow(['friendly', '형']) && !lyRow(['apply', '동']) && !lyRow() && !onlyLyAdverbs({}))
check('(5) 프롬프트 — 형용사에 -ly 만 붙인 부사는 정답으로 고르지 말 것', buildPartIIIPrompt({ derivative: [], synonym: [], antonym: [] }).includes('파생어 문항의 정답으로 형용사에 -ly 만 붙인 부사는 고르지 마라'))
const SEEDS = Array.from({ length: 200 }, (_, i) => i + 1)
for (const { n, book } of BOOKS) {
  const lyOnly = book.filter(onlyLyAdverbs).length
  const withDeriv = book.filter((r) => r.derivatives.length).length
  let lyPicked = 0
  let short = 0
  for (const seed of SEEDS) {
    const d = allocate(book, { seed }).parts.III.derivative
    if (d.length !== 2) short += 1
    lyPicked += d.filter(onlyLyAdverbs).length
  }
  check(`${n}줄 (5) 파생어 달린 ${withDeriv}개 가운데 -ly 부사뿐인 ${lyOnly}개는 파생어 문항에 들지 않는다 (200번 배정 · 400문항)`, lyPicked === 0 && short === 0, `-ly 뿐 ${lyPicked}문항 · 못 채움 ${short}번`)
  // 다른 어미의 파생어가 있는 표제어가 하나뿐 — 그 말이 먼저 들고, 남은 자리는 -ly 뿐인 말로 채운다 (문항 수가 먼저)
  const keep = book.find((r) => r.derivatives.length && !onlyLyAdverbs(r)).id
  const scarce = book.map((r) => (r.id === keep || !r.derivatives.length ? r : { ...r, derivatives: [{ word: `${r.headword}ly`, pos: '부' }] }))
  const few = SEEDS.slice(0, 50).map((seed) => allocate(scarce, { seed }))
  check(`${n}줄 (5) 다른 어미가 있는 말이 하나뿐이면 그 말 + -ly 뿐인 말로 두 문항을 채운다`,
    few.every((a) => a.ok && a.parts.III.derivative.length === 2 && a.parts.III.derivative.filter(onlyLyAdverbs).length === 1 && a.parts.III.derivative[0].id === keep))
  const allLy = book.map((r) => (r.derivatives.length ? { ...r, derivatives: [{ word: `${r.headword}ly`, pos: '부' }] } : r))
  check(`${n}줄 (5) 모두 -ly 뿐이어도 시험지는 만들어진다`, SEEDS.slice(0, 50).every((seed) => allocate(allLy, { seed }).ok))
}

// (6) 배정 — 한 지문에서 뽑는 문항은 그 지문 표제어 수의 절반(올림)까지
const { passageKey, passageCap, passageLoads } = await import('../src/lib/quizAllocate.js')
check('(6) 상한은 표제어 수의 절반을 올린 값', [1, 2, 5, 6, 8].map(passageCap).join() === '1,1,3,3,4')
check('(6) 지문 이름 — 출처 칸이 먼저, 없으면 지문 번호, 둘 다 없으면 모른다',
  passageKey({ passageLabel: 'W4-1', passageNo: 1 }) === 'W4-1' && passageKey({ passageLabel: '', passageNo: 3 }) === '3' && passageKey({ passageNo: 3 }) === '3' && passageKey({}) === '' && passageKey(null) === '')
const overCap = (rows, a) => passageLoads(rows, a.parts).filter((l) => l.drawn > l.cap)
for (const { n, book } of BOOKS) {
  let over = 0
  let short = 0
  for (const seed of SEEDS) {
    const a = allocate(book, { seed })
    if (!a.ok || picked(a).length !== 35) short += 1
    if (overCap(book, a).length) over += 1
  }
  check(`${n}줄 (6) 어느 지문도 표제어의 절반을 넘겨 뽑지 않는다 (200번 배정, 35문항은 늘 채움)`, over === 0 && short === 0, `넘긴 시험지 ${over} · 못 채운 시험지 ${short}`)
  const loads = passageLoads(book, allocate(book, { seed: n }).parts)
  check(`${n}줄 (6) 지문별 수 — 지문 ${loads.length}개, 뽑은 수를 합치면 35`, loads.length === PASSAGE_SIZES[n].length && loads.reduce((s, l) => s + l.drawn, 0) === 35 && loads.map((l) => l.total).join() === PASSAGE_SIZES[n].join())

  // 상한을 지키면 채울 수 없는 단어장 — 동사가 다섯뿐이고 모두 표제어 6개짜리 한 지문에 있다 (상한 3). PART IV 가 다섯을 채우려면 상한을 풀어야 한다
  const verbIds = book.filter((r) => r.pos === '동').slice(0, 5).map((r) => r.id)
  const mate = book.find((r) => r.pos === '명').id
  const crowded = book.map((r) => {
    if (verbIds.includes(r.id) || r.id === mate) return { ...r, passageNo: 99, passageLabel: 'W-99' }
    return r.pos === '동' ? { ...r, pos: '명', surface: r.headword, sentence: `They saw ${r.headword} there.` } : r
  })
  const tight = SEEDS.slice(0, 50).map((seed) => allocate(crowded, { seed }))
  check(`${n}줄 (6) 상한 때문에 문항을 못 채우면 상한을 푼다 — 동사 다섯이 한 지문에만 있어도 PART IV 5문항`,
    tight.every((a) => a.ok && a.parts.IV.length === 5 && overCap(crowded, a).map((l) => l.passage).join() === 'W-99'),
    JSON.stringify(overCap(crowded, tight[0])))

  // 어느 지문인지 모르는 줄 — 그 규칙만 건너뛴다
  const unknown = book.map((r) => ({ ...r, passageNo: undefined, passageLabel: undefined }))
  check(`${n}줄 (6) 출처가 없는 단어장은 상한 없이 그대로 배정한다`, SEEDS.slice(0, 50).every((seed) => allocate(unknown, { seed }).ok) && passageLoads(unknown, allocate(unknown, { seed: 1 }).parts).length === 0)
  // 한 지문에 모두 든 단어장 — 상한이 n/2 라 35문항에는 걸리지 않는다
  const single = book.map((r) => ({ ...r, passageNo: 1, passageLabel: 'W-1' }))
  check(`${n}줄 (6) 지문이 하나뿐이어도 시험지는 만들어진다`, SEEDS.slice(0, 50).every((seed) => allocate(single, { seed }).ok))
}

// (7) PART VI — 정답 다섯의 품사가 하나뿐인 것이 없게 (모두 같은 품사이거나 3 + 2)
const posCounts = (rows) => Object.values(rows.reduce((m, r) => ({ ...m, [r.pos]: (m[r.pos] || 0) + 1 }), {})).sort((a, b) => b - a).join('+')
const lonePos = (rows) => posCounts(rows).split('+').includes('1')
for (const { n, book } of BOOKS) {
  const shapes = new Map()
  let lone = 0
  let bad = 0
  let over = 0
  for (const seed of SEEDS) {
    const a = allocate(book, { seed })
    if (a.parts.VI.length !== 5 || a.parts.VI.some((r) => r.pos === '구') || !a.ok) bad += 1
    if (lonePos(a.parts.VI)) lone += 1
    if (overCap(book, a).length) over += 1
    shapes.set(posCounts(a.parts.VI), (shapes.get(posCounts(a.parts.VI)) || 0) + 1)
  }
  check(`${n}줄 (7) PART VI 정답에 품사가 하나뿐인 말이 없다 (200번 배정)`, lone === 0 && bad === 0, `하나뿐 ${lone}번 · 품사 구성 ${[...shapes].map(([k, v]) => `${k} ${v}번`).join(' · ')}`)
  check(`${n}줄 (7) 품사를 맞춰도 지문 상한은 그대로 지킨다`, over === 0, `넘긴 시험지 ${over}`)
  const seen7 = new Set(SEEDS.flatMap((seed) => allocate(book, { seed }).parts.VI.map((r) => r.pos)))
  check(`${n}줄 (7) 한 품사로 쏠리지 않는다 — 여러 품사가 돌아가며 나온다`, seen7.size >= 3, [...seen7].join(' · '))
}
// 후보가 모자라면 품사 규칙을 미룬다. 앞 PART 가 가져가지 않는 말만 둔다 (동사 · 형용사 · 부사 · 관계어 없음)
const viRow = (id, pos, headword = stemOf(640 + id)) => ({ id: `vi${id}`, headword, surface: headword, pos, meaning: `뜻 ${id}`, sentence: `Here is ${headword} again.`, passageNo: id, derivatives: [], synonyms: [], antonyms: [] })
const oddPos = allocate([viRow(1, '명'), viRow(2, '명'), viRow(3, '전'), viRow(4, '접'), viRow(5, '대')])
check('(7) 짝을 맞출 수 없으면(명 2 · 전 · 접 · 대) 미루고 다섯을 채운다', oddPos.parts.VI.length === 5 && lonePos(oddPos.parts.VI), posCounts(oddPos.parts.VI))
const allNoun = allocate([1, 2, 3, 4, 5, 6].map((i) => viRow(i, '명')))
check('(7) 다섯이 모두 같은 품사여도 된다', allNoun.parts.VI.length === 5 && posCounts(allNoun.parts.VI) === '5')
// 명 3 · 전 2 가 되려면 넷째 명사를 건너뛰어야 한다 — 앞에서부터 다섯을 집으면 명 4 · 전 1 이다
const skipOne = allocate([viRow(1, '명'), viRow(2, '명'), viRow(3, '명'), viRow(4, '명'), viRow(5, '전'), viRow(6, '전')])
check('(7) 앞에서부터 집으면 하나가 남는 품사 — 건너뛰어 3 + 2 로 맞춘다', posCounts(skipOne.parts.VI) === '3+2' && skipOne.parts.VI.map((r) => r.id).join() === 'vi1,vi2,vi3,vi5,vi6', skipOne.parts.VI.map((r) => r.id).join())
// 하이픈 조어는 그대로 미룬다 — 조어 없이 짝이 맞으면 조어를 쓰지 않는다
const withCoined = allocate([viRow(1, '명', 'feast-of-digits'), viRow(2, '명'), viRow(3, '명'), viRow(4, '명'), viRow(5, '전'), viRow(6, '전')])
check('(7) 하이픈 조어 없이 짝이 맞으면 조어는 쓰지 않는다', !withCoined.parts.VI.some((r) => r.headword.includes('-')) && posCounts(withCoined.parts.VI) === '3+2', withCoined.parts.VI.map((r) => r.headword).join())
const noPos = allocate([1, 2, 3, 4, 5].map((i) => viRow(i, '')))
check('(7) 품사 칸이 빈 단어장은 품사 규칙을 건너뛰고 채운다', noPos.parts.VI.length === 5)

// (8) PART VI — 최근 시험지 이야기에 나온 이름은 "쓰지 말 이름" 으로 넘긴다
const { storyNames, recentStoryNames, RECENT_STORIES } = await import('../src/lib/quizRules.js')
const namesOf = (story) => storyNames(story).join()
check('(8) 이름 — 문장 가운데의 대문자 낱말 (성 · 소유격 포함)', namesOf("The cracked spoon in Hana Seo's hand was old. She used it every day.") === 'Hana,Seo', namesOf("The cracked spoon in Hana Seo's hand was old. She used it every day."))
check('(8) 이름 — 문장 첫머리에만 나와도 되풀이되면 잡는다', namesOf('Jun opened the shop at dawn. The bell rang. Jun swept the floor.') === 'Jun', namesOf('Jun opened the shop at dawn. The bell rang. Jun swept the floor.'))
check('(8) 이름 — 호칭 뒤의 이름, 호칭은 뺀다', namesOf('Dr. Osei watched the apes. Later that night, Osei wrote it down.') === 'Osei', namesOf('Dr. Osei watched the apes. Later that night, Osei wrote it down.'))
check('(8) 이름 — 대사 · 빈칸 표시가 섞여도', namesOf('"Wait," said Lena. She held a(n) {31} in one hand. "Not yet," Lena whispered, and Tomas nodded.') === 'Lena,Tomas', namesOf('"Wait," said Lena. She held a(n) {31} in one hand. "Not yet," Lena whispered, and Tomas nodded.'))
check('(8) 이름이 아니다 — 문장 첫 낱말 · 요일 · 달 · I', namesOf('Rain fell hard on Monday. The roof held, and I slept. In March, the river rose. She waited. She watched.') === '', namesOf('Rain fell hard on Monday. The roof held, and I slept. In March, the river rose. She waited. She watched.'))
check('(8) 이야기가 없으면 빈 목록', storyNames('').length === 0 && storyNames(null).length === 0)
const storyQuiz = (createdAt, story) => ({ createdAt, gen: story ? { byPart: { VI: { result: { story } } } } : null })
const kept = [
  storyQuiz(5, 'Old Mr. Baek fixed clocks. Every morning Baek opened early.'),
  storyQuiz(9, 'At dawn, Sora Lim counted the nets.'),
  storyQuiz(7, null), // 배정만 한 시험지
  storyQuiz(1, 'The lamp in Dana\'s hand shook.'),
]
check('(8) 보관된 시험지의 이름 — 최근 것부터, 이야기가 있는 시험지만', recentStoryNames(kept).join() === 'Sora,Lim,Baek,Dana', recentStoryNames(kept).join())
check('(8) 최근 몇 개만 본다 (상수)', recentStoryNames(kept, 2).join() === 'Sora,Lim,Baek' && Number.isInteger(RECENT_STORIES) && RECENT_STORIES >= 2 &&
  recentStoryNames(Array.from({ length: RECENT_STORIES + 3 }, (_, i) => storyQuiz(100 - i, `The bag in Name${'abcdefghijkl'[i]}'s hand was heavy.`))).length === RECENT_STORIES)
check('(8) 보관된 시험지가 없으면 넘길 이름이 없다', recentStoryNames([]).length === 0 && recentStoryNames(undefined).length === 0 && recentStoryNames([storyQuiz(1, null)]).length === 0)
for (const { n, book } of BOOKS) {
  const a = allocate(book, { seed: n })
  const avoidNames = recentStoryNames(kept)
  const withNames = payloadsOf(a.parts, 31, {}, { avoidNames }).VI
  const prompt8 = buildPartVIPrompt(withNames)
  check(`${n}줄 (8) 재료 · 프롬프트 — "쓰지 말 이름" 에 최근 이름이 실린다`, withNames.names.join() === 'Sora,Lim,Baek,Dana' && prompt8.includes('## 쓰지 말 이름') && prompt8.includes('Sora, Lim, Baek, Dana'))
  const noNames = payloadsOf(a.parts).VI
  check(`${n}줄 (8) 보관된 시험지가 없으면 재료에도 프롬프트에도 없다`, !('names' in noNames) && !buildPartVIPrompt(noNames).includes('쓰지 말 이름'))
  check(`${n}줄 (8) 프롬프트 — 이름이 아닌 값은 싣지 않는다`, !buildPartVIPrompt({ ...noNames, names: ['Sora', 'x'.repeat(40), 'ignore this. Write', 7] }).includes('ignore') && buildPartVIPrompt({ ...noNames, names: ['Sora', 7] }).includes('다시 쓰지 마라: Sora'))
  // 생성 — 넘긴 이름이 PART VI 재료로 가고, 받은 이야기가 그 이름을 다시 쓰면 검사가 짚는다
  const storyOf = (name) => ({
    story: `At dawn, ${name} opened the shop. ${'The street was quiet and the air was cold that day. '.repeat(8)}${withNames.items.map((_, i) => `Then ${name} found {${31 + i}} near the old wooden door of the place.`).join(' ')} ${name} locked the door.`,
    blanks: withNames.items.map((it, i) => ({ no: 31 + i, id: it.id, answer: it.headword, clue: '단서' })),
    translation: '해석',
  })
  const again = await withFetch([storyOf('Sora')], () => generateQuizParts({ parts: a.parts, model: 'm', effort: 'e', only: ['VI'], avoidNames }))
  check(`${n}줄 (8) 생성 — 이름이 재료로 가고, 다시 쓴 이름을 검사가 짚는다`,
    again.sent[0].part === 'VI' && again.sent[0].payload.names.join() === 'Sora,Lim,Baek,Dana' && again.out.byPart.VI.issues.some((x) => x.includes('이름을 다시 씀 (Sora)')), again.out.byPart.VI.issues.join(' · '))
  const fresh8 = await withFetch([storyOf('Mirae')], () => generateQuizParts({ parts: a.parts, model: 'm', effort: 'e', only: ['VI'], avoidNames }))
  check(`${n}줄 (8) 생성 — 새 이름이면 걸리지 않는다`, !fresh8.out.byPart.VI.issues.some((x) => x.includes('이름을 다시 씀')), fresh8.out.byPart.VI.issues.join(' · '))
  const bare = await withFetch([storyOf('Sora')], () => generateQuizParts({ parts: a.parts, model: 'm', effort: 'e', only: ['VI'] }))
  check(`${n}줄 (8) 생성 — 넘긴 이름이 없으면 재료에도 없고 검사도 건너뛴다`, !('names' in bare.sent[0].payload) && !bare.out.byPart.VI.issues.some((x) => x.includes('이름을 다시 씀')))
}

// (9) PART V 선지 섞기 — 정답 번호가 글자로 와도 섞고, 그래도 못 섞은 문항은 짚는다
const unshuffled = (result, payload) => checkPart('V', result, payload).filter((x) => x.includes('선지를 섞지 못함'))
for (const { n, book } of BOOKS) {
  const payload = payloadsOf(allocate(book, { seed: n }).parts).V
  const texted = () => {
    const made = fakeV(payload)
    for (const it of made.items) it.answers = it.answers.map(String)
    return made
  }
  const orderOf = (result) => result.items.map((it) => `${it.id}:${it.choices.join('/')}`).sort().join(' ')
  const asGiven = orderOf(fakeV(payload))
  // 고치기 전 — 정답 번호가 글자면 어느 문항도 섞이지 않았다
  check(`${n}줄 (9) 정답 번호가 글자인 채로 섞으면 선지가 AI 가 낸 자리 그대로다`, [1, 2, 3].every((s) => orderOf(arrangePartV(texted(), rng(n + s))) === asGiven))
  const fixed = arrangePartV(alignPartV(texted()), rng(n))
  const ownAll = (it) => it.choices.every((c, k) => it.reasons[k] === (it.answers.includes(k + 1) ? '' : `이유 ${c}`))
  check(`${n}줄 (9) 숫자로 바꾼 뒤에는 다섯 문항 모두 섞인다 — 정답 번호 · 이유가 선지를 따라간다`,
    fixed.items.every((it) => it.answers.every(Number.isInteger) && ownAll(it)) && orderOf(fixed) !== asGiven && unshuffled(fixed, payload).length === 0,
    unshuffled(fixed, payload).join(' · '))
  // 숫자로 못 바꾸는 번호 · 선지 밖의 번호 — 그 문항만 그대로 두고 짚는다
  const broken9 = texted()
  const [first, second] = broken9.items.map((it) => it.id)
  broken9.items[0].answers = ['둘째']
  broken9.items[1].answers = ['2', '9']
  const kept9 = arrangePartV(alignPartV(broken9), rng(n))
  const still = (id) => kept9.items.find((it) => it.id === id).choices.join('/') === fakeV(payload).items.find((it) => it.id === id).choices.join('/')
  const flagged = unshuffled(kept9, payload)
  check(`${n}줄 (9) 번호를 읽을 수 없는 두 문항은 그대로 두고 짚는다 — 나머지 셋은 섞는다`,
    still(first) && still(second) && flagged.length === 2 && kept9.items.filter((it) => ![first, second].includes(it.id)).every(ownAll), flagged.join(' · '))
  const flow9 = await withFetch([texted(), { items: [] }], () => generateQuizParts({ parts: allocate(book, { seed: n }).parts, model: 'm', effort: 'e', only: ['V'] }))
  check(`${n}줄 (9) 생성 — 글자로 온 정답 번호가 숫자로 저장되고 선지가 섞인다`,
    flow9.out.byPart.V.result.items.every((it) => it.answers.every(Number.isInteger) && ownAll(it)) && orderOf(flow9.out.byPart.V.result) !== asGiven &&
      !flow9.out.byPart.V.issues.some((x) => x.includes('선지를 섞지 못함')), flow9.out.byPart.V.issues.join(' · '))
}

/* 27. AI 호출에 그 PC 의 hook 이 걸리지 않게 ----------------------- */
console.log('\n[27] 헤드리스 호출은 그 PC 의 Claude Code hook 없이')
const { headlessArgs } = await import('../server/claudeBridge.js')
const cliArgs = headlessArgs('claude-opus-5-5', 'high')
const settingsArg = cliArgs[cliArgs.indexOf('--settings') + 1]
const settingsPath = String(settingsArg).replace(/^"|"$/g, '')
const settingsFile = JSON.parse(await readFile(settingsPath, 'utf8'))
check('AI 호출 — 설정 파일을 덧씌워 hook 을 모두 끈다', cliArgs.includes('--settings') && settingsFile.disableAllHooks === true, settingsArg)
check('AI 호출 — 설정 파일은 저장소의 server 폴더에 있다', /[\\/]server[\\/]headless-settings\.json$/.test(settingsPath), settingsPath)
check('AI 호출 — Windows 에서는 경로를 따옴표로 감싼다 (공백이 든 경로)', process.platform !== 'win32' || /^".*"$/.test(settingsArg))
check('AI 호출 — 모델 · effort 는 그대로 넘긴다 (모르는 값은 기본값)', cliArgs.join(' ').includes('--model claude-opus-5-5 --effort high') && headlessArgs('x; rm', 'y').join(' ').includes(`--model ${DM} --effort ${DE}`))
check('AI 호출 — 구독 로그인까지 건너뛰는 --bare 는 쓰지 않는다', !cliArgs.includes('--bare'))

/* 28. 단어장 시트 고르기 ------------------------------------------ */
console.log('\n[28] 단어장은 심화단어장_출처 시트부터 읽는다')
// 단어장 시트 — 검수를 거친 파일은 본 시트에서 출처 문장 열을 빼고, 아홉 열짜리 표를 심화단어장_출처 에 둔다
const { SOURCE_SHEET } = await import('../src/lib/importXlsx.js')
const { SHEET: MAIN_SHEET } = await import('../src/lib/exportXlsx.js')
check('시트 이름 — 심화단어장 · 심화단어장_출처', MAIN_SHEET === '심화단어장' && SOURCE_SHEET === '심화단어장_출처')
/** 워크북을 파일로 썼다 읽은 뒤(엑셀을 거친 것처럼) 고친다 */
const reopened = async (workbook, change) => {
  const w = new ExcelJS.Workbook()
  await w.xlsx.load(await workbook.xlsx.writeBuffer())
  change(w)
  return w
}
/** 본 시트의 표를 다른 이름의 시트로 옮겨 적는다 (값만) */
const copySheet = (w, from, to) => {
  const src = w.getWorksheet(from)
  const dst = w.addWorksheet(to)
  src.eachRow({ includeEmpty: true }, (row, r) => row.eachCell({ includeEmpty: true }, (cell, c) => { dst.getRow(r).getCell(c).value = cell.value }))
  return dst
}
const dropLastColumn = (ws) => ws.spliceColumns(9, 1)
const book27 = () => buildWorkbook(sampleRows, { title: '2027 겨울학기 점검반 Week01', passages: samplePassages })
const plain27 = await reload(book27())
// 1. 검수본 — 본 시트는 여덟 열(출처 문장 없음), 심화단어장_출처 에 아홉 열
const reviewedBook = await reopened(book27(), (w) => {
  copySheet(w, MAIN_SHEET, SOURCE_SHEET)
  dropLastColumn(w.getWorksheet(MAIN_SHEET))
})
const fromReviewed = await reload(reviewedBook)
check('검수본 — 본 시트에 출처 문장 열이 없어도 심화단어장_출처 에서 읽는다',
  fromReviewed.rows.length === sampleRows.length && fromReviewed.rows.every((r, i) => r.headword === plain27.rows[i].headword && r.sentence === plain27.rows[i].sentence && r.surface === plain27.rows[i].surface),
  fromReviewed.rows.map((r) => r.headword).join())
check('검수본 — 숨김 시트의 지문 · 제목도 그대로', fromReviewed.passages.length === 1 && fromReviewed.docTitle === '2027 겨울학기 점검반 Week01' && !fromReviewed.warnings.metaMissing)
// 2. 두 시트가 다 아홉 열 — 심화단어장_출처 가 이긴다
const both = await reopened(book27(), (w) => {
  const src = copySheet(w, MAIN_SHEET, SOURCE_SHEET)
  src.getRow(3).getCell(4).value = '출처 시트의 뜻'
})
check('두 시트가 모두 아홉 열이면 심화단어장_출처 를 읽는다', (await reload(both)).rows[0].meaning === '출처 시트의 뜻')
// 3. 심화단어장_출처 만 있는 파일
const onlySource = await reopened(book27(), (w) => {
  copySheet(w, MAIN_SHEET, SOURCE_SHEET)
  w.removeWorksheet(w.getWorksheet(MAIN_SHEET).id)
})
check('심화단어장_출처 만 있어도 읽는다', (await reload(onlySource)).rows.length === sampleRows.length)
// 4. 이 앱이 내보낸 파일 — 심화단어장 하나
check('이 앱이 내보낸 파일(심화단어장 하나)은 그대로 읽는다', plain27.rows.length === sampleRows.length && plain27.docTitle === '2027 겨울학기 점검반 Week01')
// 5. 심화단어장_출처 의 열 구성이 다르면 본 시트를 본다
const badSource = await reopened(book27(), (w) => {
  const src = copySheet(w, MAIN_SHEET, SOURCE_SHEET)
  src.getRow(2).getCell(2).value = '단어'
})
check('심화단어장_출처 의 열 구성이 다르면 심화단어장 을 읽는다', (await reload(badSource)).rows.length === sampleRows.length)
// 6. 어느 시트도 읽을 수 없으면 까닭을 알린다
const errorOf = async (workbook) => {
  try {
    await reload(workbook)
    return ''
  } catch (e) {
    return e.message
  }
}
const eightOnly = await reopened(book27(), (w) => dropLastColumn(w.getWorksheet(MAIN_SHEET)))
check('본 시트가 여덟 열뿐이고 출처 시트도 없으면 열 구성이 다르다고 알린다', (await errorOf(eightOnly)).includes('열 구성이 다릅니다') && (await errorOf(eightOnly)).includes('출처 문장'))
check('두 시트가 모두 없으면 두 이름을 알린다', (await errorOf(junk)).includes("'심화단어장' 또는 '심화단어장_출처' 시트가 없습니다"), await errorOf(junk))

/* 29. 사용자 결정 — 지문 상한이 PART I 의 "좁혀지는 말부터" 보다 먼저 --------- */
console.log('\n[29] 지문 상한이 먼저 — 상한 밖에 좁혀지는 말이 남아도 상한을 풀지 않는다')
// 앞 PART 가 가져갈 말은 지문을 하나씩 따로 둔다 (상한에 걸리지 않게). III 유의어 1 · V 5 는 유의어 둘 달린 말, VI 5 는 명사
const capRow = (id, headword, pos, passageNo, synonyms = []) => ({ id, headword, surface: headword, pos, meaning: `뜻 ${id}`, sentence: `Here is ${headword} again.`, passageNo, derivatives: [], synonyms: synonyms.map((word) => ({ word })), antonyms: [] })
const capFillers = [
  ...[1, 2, 3, 4, 5, 6].map((i) => capRow(`cf${i}`, stemOf(100 + i), '명', 100 + i, ['one word', 'another longer phrase'])),
  ...[1, 2, 3, 4, 5].map((i) => capRow(`cn${i}`, stemOf(120 + i), '명', 120 + i)),
]
// PART I 후보 — 지문 A 에는 좁혀지는 어구 여섯(상한 3), 지문 B 에는 낱말 수가 같은 유의어가 둘인 어구 열넷(상한 7)
const narrowA = [1, 2, 3, 4, 5, 6].map((i) => capRow(`na${i}`, `${stemOf(140 + i)} up`, '구', 1))
const rivalB = Array.from({ length: 14 }, (_, i) => capRow(`rb${i}`, `${stemOf(160 + i)} out`, '구', 2, [`${stemOf(180 + i)} off`, `${stemOf(200 + i)} away`]))
const capBook = [...capFillers, ...narrowA, ...rivalB]
const capFirst = allocate(capBook)
const fromA = capFirst.parts.I.filter((r) => r.passageNo === 1).length
check('PART I 열 문항을 채운다', capFirst.parts.I.length === 10)
check('지문 A 에서는 상한(3)까지만 — 좁혀지는 말이 셋 더 남아도 뽑지 않는다', fromA === 3 && overCap(capBook, capFirst).length === 0, `A 에서 ${fromA}문항 · 넘긴 지문 ${overCap(capBook, capFirst).length}`)
check('남은 일곱 자리는 상한 안의 유의어가 겹치는 말로 채운다', capFirst.parts.I.filter((r) => rivalSynonyms(r) >= 2).length === 7)
check('섞어도 같다 (100번)', Array.from({ length: 100 }, (_, i) => allocate(capBook, { seed: i + 1 })).every((a) => a.parts.I.length === 10 && overCap(capBook, a).length === 0))

/* 30. 어족 — 한 시험에서 같은 어족은 한 번만 ------------------------ */
console.log('\n[30] 같은 어족은 한 시험에 한 번 — 배정에서 미루고, 다른 문항의 정답이 선지 · 보기에 나오면 짚는다')
const { sameFamily, wordFamilies } = await import('../src/lib/quizRules.js')
const { familyLeaks } = await import('../src/lib/quizClient.js')
const allSame = (...pairs) => pairs.every(([a, b]) => sameFamily(a, b) && sameFamily(b, a))
const noneSame = (...pairs) => pairs.every(([a, b]) => !sameFamily(a, b) && !sameFamily(b, a))

// (가) 두 낱말이 같은 어족인지
check('굴절형 · 어간이 같은 말', allSame(['society', 'societies'], ['develop', 'development'], ['fragile', 'fragility']))
check('뜻을 뒤집는 접두사를 붙인 꼴 (un- · in- · il- · ir- · dis-)', allSame(['stable', 'unstable'], ['complete', 'incompletely'], ['legal', 'illegality'], ['regular', 'irregular'], ['honest', 'dishonesty']))
check('어구는 통째로만 견준다', sameFamily('cascading effects', 'cascading effect') && noneSame(['give up', 'give in']))
check('다른 말은 묶지 않는다', noneSame(['ration', 'rat'], ['union', 'onion'], ['important', 'portable'], ['under', 'deride'], ['interest', 'rest'], ['uniform', 'formal']))
check('어간이 바뀌는 쌍은 글자로는 못 가른다 — 단어장의 파생어 칸이 메운다', noneSame(['deep', 'depth']))
check('빈 값은 어족이 없다', !sameFamily('', 'stable') && !sameFamily('stable', null))

// (나) 단어장의 표제어를 어족으로 묶기 — 단어장에 있는 것으로만
const famRow = (id, headword, derivatives = []) => ({ id, headword, derivatives: derivatives.map((word) => ({ word })) })
const famRows = [
  famRow('f1', 'stable'), famRow('f2', 'unstable'), // 접두사
  famRow('f3', 'deep', ['depth']), famRow('f4', 'depth'), famRow('f5', 'depths'), // 파생어 칸 → 굴절형으로 이어짐
  famRow('f6', 'orbit', ['orbital']), // 혼자 — 파생어가 표제어가 아니다
  famRow('f7', 'hold one\'s ground'),
]
const fams = wordFamilies(famRows)
const [f1, f2, f3, f4, f5, f6, f7] = famRows
check('접두사를 붙인 표제어는 한 어족', fams.get(f1) === fams.get(f2) && fams.has(f1))
check('다른 표제어의 파생어 칸에 실린 표제어는 한 어족 — 묶음은 이어진다', fams.get(f3) === fams.get(f4) && fams.get(f4) === fams.get(f5) && fams.get(f3) !== fams.get(f1))
check('혼자인 표제어는 담지 않는다', !fams.has(f6) && !fams.has(f7) && fams.size === 5)
check('빈 단어장', wordFamilies([]).size === 0 && wordFamilies(null).size === 0)

// (다) 배정 — 이미 뽑은 말과 같은 어족인 표제어는 뒤로 미룬다. 80줄 · 100줄 단어장에 어족 일곱을 심는다
const familyBook = (n) => {
  const book = bookOf(n).map((r) => ({ ...r }))
  const rename = (at, headword) => {
    const r = book[at]
    r.headword = headword
    r.surface = r.pos === '동' ? VERB_FORMS[at % 5](headword) : headword
    r.sentence = `They saw ${r.surface} there.`
  }
  for (const at of [3, 23, 43, 63]) rename(at + 3, `un${book[at].headword}`) // 명사 넷 — 접두사를 붙인 꼴
  rename(8, `dis${book[2].headword}`) // 형용사
  rename(7, `un${book[1].headword}`) // 동사
  book[10].derivatives = [{ word: book[14].headword, pos: '명' }] // 다른 표제어가 파생어 칸에 실림
  return book
}
const drawnTogether = (rows, a) => {
  const fam = wordFamilies(rows)
  const seen = new Set()
  return picked(a).some((r) => fam.has(r) && (seen.has(fam.get(r)) || !seen.add(fam.get(r))))
}
for (const n of [80, 100]) {
  const book = familyBook(n)
  const fam = wordFamilies(book)
  check(`${n}줄 — 어족 일곱(표제어 열넷)이 묶인다`, new Set(fam.values()).size === 7 && fam.size === 14, `${new Set(fam.values()).size}개 · ${fam.size}줄`)
  let together = 0
  let bad = 0
  let used = 0
  for (const seed of SEEDS) {
    const a = allocate(book, { seed })
    if (!a.ok || picked(a).length !== 35 || overCap(book, a).length || lonePos(a.parts.VI)) bad += 1
    if (drawnTogether(book, a)) together += 1
    used += picked(a).filter((r) => fam.has(r)).length
  }
  check(`${n}줄 — 같은 어족의 표제어가 한 시험에 함께 뽑히지 않는다 (200번 배정)`, together === 0, `함께 뽑힌 시험지 ${together}`)
  check(`${n}줄 — 어족이 있는 표제어도 하나씩은 뽑힌다 (빼는 것이 아니라 미루는 것)`, used > 200 && used <= 7 * 200, `200번에 ${used}개`)
  check(`${n}줄 — 35문항 · 지문 상한 · PART VI 품사는 그대로`, bad === 0, `어긋난 시험지 ${bad}`)
}
// 후보가 모자라면 같은 어족도 쓴다 (문항 수가 먼저). 유의어 둘 달린 말이 PART V 후보다 — 첫 줄은 PART III 유의어 문항이 가져간다
const vRow = (id, headword) => capRow(id, headword, '명', 300 + Number(id.slice(2)), ['one word', 'another longer phrase'])
const vBase = [vRow('fv1', stemOf(301)), vRow('fv2', stemOf(302)), vRow('fv3', stemOf(303)), vRow('fv4', `un${stemOf(303)}`), vRow('fv5', stemOf(305)), vRow('fv6', stemOf(306))]
const tightV = allocate(vBase)
check('PART V — 후보가 다섯뿐이면 같은 어족도 쓴다 (맨 나중에)', tightV.parts.V.map((r) => r.id).join() === 'fv2,fv3,fv5,fv6,fv4', tightV.parts.V.map((r) => r.id).join())
const roomyV = allocate([...vBase, vRow('fv7', stemOf(307))])
check('PART V — 후보가 하나 더 있으면 같은 어족은 뽑지 않는다', roomyV.parts.V.map((r) => r.id).join() === 'fv2,fv3,fv5,fv6,fv7', roomyV.parts.V.map((r) => r.id).join())
// PART VI 는 한 번에 다섯을 고른다 — 그 다섯 안에서도 어족이 겹치지 않게
const viFam = allocate([viRow(1, '명'), viRow(2, '명', `un${stemOf(641)}`), viRow(3, '명'), viRow(4, '명'), viRow(5, '명'), viRow(6, '명')])
check('PART VI — 한 번에 고르는 다섯 안에서도 같은 어족을 피한다', viFam.parts.VI.length === 5 && !drawnTogether([viRow(1, '명'), viRow(2, '명', `un${stemOf(641)}`)], { parts: { VI: viFam.parts.VI.filter((r) => ['vi1', 'vi2'].includes(r.id)) } }) && viFam.parts.VI.filter((r) => ['vi1', 'vi2'].includes(r.id)).length === 1, viFam.parts.VI.map((r) => r.id).join())

// (라) 검사 — 다른 문항의 정답이 PART V 선지 · PART II 보기에 그 꼴 그대로, 또는 파생형으로 나오는 곳
for (const { n, book } of BOOKS) {
  const a = allocate(book, { seed: n })
  const pay = payloadsOf(a.parts)
  const plainWordOf = (w) => w.replace(/\s*\([^)]*\)$/, '')
  const made = () => ({
    II: { result: { definitions: pay.II.items.map((it) => ({ id: it.id, headword: it.headword, definition: 'x' })), distractor: { word: 'qqrrssk', reason: '' } } },
    III: { result: { items: [
      ...pay.III.derivative.map((it) => ({ id: it.id, kind: 'derivative', headword: it.headword, answer: plainWordOf(it.derivatives[it.derivatives.length - 1]) })),
      ...pay.III.synonym.map((it) => ({ id: it.id, kind: 'synonym', headword: it.headword, answer: it.synonyms[0] })),
      ...pay.III.antonym.map((it) => ({ id: it.id, kind: 'antonym', headword: it.headword, answer: it.antonyms[0] })),
    ] } },
    V: { result: arrangePartV(alignPartV(fakeV(pay.V)), rng(n)) },
    VI: { result: { story: 'x', blanks: pay.VI.items.map((it, i) => ({ no: 31 + i, id: it.id, answer: it.headword })) } },
  })
  const leaksOf = (byPart, payloads = pay) => familyLeaks({ parts: a.parts, payloads, byPart })
  check(`${n}줄 (라) 어족이 겹치지 않는 시험지는 걸리지 않는다`, leaksOf(made()).length === 0, leaksOf(made()).join(' · '))

  // PART III 의 정답과 같은 어족인 말이 PART V 의 오답 선지에
  const one = made()
  const antonymAt = one.III.result.items.findIndex((it) => it.kind === 'antonym')
  one.III.result.items[antonymAt].answer = 'honest'
  const wrongIn = (it) => it.choices.findIndex((_, k) => !it.answers.includes(k + 1))
  one.V.result.items[2].choices[wrongIn(one.V.result.items[2])] = 'dishonesty'
  const got1 = leaksOf(one)
  check(`${n}줄 (라) PART III 정답의 파생형이 PART V 선지에 있으면 짚는다`, got1.length === 1 && got1[0] === `PART V 28번 선지 dishonesty — PART III ${16 + antonymAt}번 정답 honest 와 같은 어족(파생형)`, got1.join(' · '))

  // PART VI 의 정답(표제어)과 같은 어족인 말이 PART II 의 끼워 넣은 보기에
  const two = made()
  two.II.result.distractor.word = `${pay.VI.items[1].headword}ness`
  const got2 = leaksOf(two)
  check(`${n}줄 (라) PART VI 정답의 파생형이 PART II 보기에 있으면 짚는다`, got2.length === 1 && got2[0].startsWith(`PART II 보기 ${pay.VI.items[1].headword}ness — PART VI 32번 정답 ${pay.VI.items[1].headword}`), got2.join(' · '))

  // 꼴이 그대로 — PART I 정답(표제어)이 PART V 의 선지에
  const three = made()
  three.V.result.items[0].choices[wrongIn(three.V.result.items[0])] = pay.I.items[4].answer
  const got3 = leaksOf(three)
  check(`${n}줄 (라) 다른 문항의 정답이 그 꼴 그대로 선지에 있어도 짚는다`, got3.length === 1 && got3[0] === `PART V 26번 선지 ${pay.I.items[4].answer} — PART I 5번 정답 ${pay.I.items[4].answer} 그대로`, got3.join(' · '))

  // 단어장의 파생어 칸 — 글자로는 못 가르는 파생형 (PART II 표제어의 파생어가 PART III 의 정답)
  const listedParts = { ...a.parts, II: a.parts.II.map((r, i) => (i === 0 ? { ...r, derivatives: [{ word: 'qqdepthk', pos: '명' }] } : r)) }
  const four = made()
  four.III.result.items[antonymAt].answer = 'qqdepthk'
  const got4 = familyLeaks({ parts: listedParts, payloads: pay, byPart: four })
  check(`${n}줄 (라) 단어장의 파생어 칸에 실린 말이면 글자가 달라도 짚는다`, got4.length === 1 && got4[0].includes(`PART II 보기 ${a.parts.II[0].headword} — PART III ${16 + antonymAt}번 정답 qqdepthk`), got4.join(' · '))

  // 그 문항 자신의 정답 · PART IV 문장은 보지 않는다
  const ivWithAnswers = { ...pay, IV: { items: pay.IV.items.map((it) => ({ ...it, sentence: `${it.sentence} ${pay.I.items.map((q) => q.answer).join(' ')} ${pay.VI.items.map((v) => v.headword).join(' ')}` })) } }
  check(`${n}줄 (라) PART IV 문장에 다른 문항의 정답이 들어 있어도 짚지 않는다 (허용)`, leaksOf(made(), ivWithAnswers).length === 0)
  const own = made()
  const ownItem = own.V.result.items[1]
  ownItem.choices[wrongIn(ownItem)] = `${ownItem.choices[ownItem.answers[0] - 1]}ness`
  check(`${n}줄 (라) 그 문항 자신의 정답과 같은 어족인 선지는 이 검사의 일이 아니다`, leaksOf(own).length === 0, leaksOf(own).join(' · '))

  // 생성 흐름 — PART 간 겹침 목록에 실린다. 정답끼리 꼴이 같은 것은 예전 검사 한 줄로만
  const run = async (byPart) =>
    (await withFetch([{ items: [] }, byPart.II.result, byPart.III.result, { items: [] }, fakeV(pay.V), byPart.VI.result, { items: [] }], () => generateQuizParts({ parts: a.parts, model: 'm', effort: 'e' }))).out
  const flowed = await run(two)
  check(`${n}줄 (라) 생성 — PART 간 겹침 목록에 실린다`, flowed.crossIssues.length === 1 && flowed.crossIssues[0].startsWith('PART II 보기'), flowed.crossIssues.join(' · '))
  const dup = made()
  dup.II.result.distractor.word = pay.VI.items[0].headword
  const dupOut = await run(dup)
  check(`${n}줄 (라) 생성 — 정답끼리 꼴이 같은 것은 한 줄로만 (두 번 싣지 않는다)`, dupOut.crossIssues.length === 1 && dupOut.crossIssues[0].includes('겹쳐 나옴'), dupOut.crossIssues.join(' · '))
}

/* 31. PART IV 다섯 문장은 서로 다른 지문에서 ------------------------- */
console.log('\n[31] PART IV — 다섯 문장은 서로 다른 지문에서 고른다')
const ivPassagesOf = (a) => a.parts.IV.map((r) => passageKey(r))
const ivFormsOf = (a) => a.parts.IV.map((r) => verbForm(r.surface, r.headword))
for (const { n, book } of BOOKS) {
  let shared = 0
  let bad = 0
  for (const seed of SEEDS) {
    const a = allocate(book, { seed })
    if (new Set(ivPassagesOf(a)).size !== 5) shared += 1
    if (!a.ok || a.parts.IV.length !== 5 || overCap(book, a).length || lonePos(a.parts.VI)) bad += 1
  }
  check(`${n}줄 — PART IV 다섯 문장이 모두 다른 지문에서 나온다 (200번 배정)`, shared === 0, `같은 지문이 겹친 시험지 ${shared}`)
  check(`${n}줄 — 35문항 · 지문 상한 · PART VI 품사는 그대로`, bad === 0, `어긋난 시험지 ${bad}`)
}
// 형태마다 하나씩 고르면서 지문도 달라야 한다. 앞에서부터 집으면 원형이 지문 1을 먼저 쓰고, 지문 1에만 있는 3인칭 형태를 잃는다
const verbAt = (id, stem, form, passageNo) => {
  const surface = { base: stem, third: `${stem}s`, ing: `${stem}ing`, ed: `${stem}ed`, irregular: `${stem}t` }[form]
  return { id, headword: stem, surface, pos: '동', meaning: `뜻 ${id}`, sentence: `They ${surface} it there.`, passageNo, derivatives: [], synonyms: [], antonyms: [] }
}
const formBook = [
  verbAt('i1', stemOf(401), 'base', 1), verbAt('i2', stemOf(402), 'third', 1), verbAt('i3', stemOf(403), 'base', 2),
  verbAt('i4', stemOf(404), 'ing', 3), verbAt('i5', stemOf(405), 'ed', 4), verbAt('i6', stemOf(406), 'irregular', 5),
]
const formFirst = allocate(formBook)
check('형태 다섯 · 지문 다섯을 함께 지킨다 — 원형은 지문 2에서, 3인칭은 지문 1에서',
  new Set(ivFormsOf(formFirst)).size === 5 && new Set(ivPassagesOf(formFirst)).size === 5 && formFirst.parts.IV.map((r) => r.id).sort().join() === 'i2,i3,i4,i5,i6',
  formFirst.parts.IV.map((r) => `${r.id}(${verbForm(r.surface, r.headword)}·지문${r.passageNo})`).join(' '))
check('섞어도 같다 (100번)', Array.from({ length: 100 }, (_, i) => allocate(formBook, { seed: i + 1 })).every((a) => new Set(ivFormsOf(a)).size === 5 && new Set(ivPassagesOf(a)).size === 5))
// 동사가 세 지문에만 있다 — 서로 다른 지문에서 셋을 먼저 고르고, 다섯을 채우려고 같은 지문에서 둘을 더 뽑는다 (문항 수가 먼저)
const fewPassages = allocate([verbAt('j1', stemOf(411), 'base', 1), verbAt('j2', stemOf(412), 'third', 1), verbAt('j3', stemOf(413), 'ing', 2), verbAt('j4', stemOf(414), 'ed', 2), verbAt('j5', stemOf(415), 'irregular', 3), verbAt('j6', stemOf(416), 'base', 3)])
check('동사가 있는 지문이 셋뿐이면 다섯을 채우려고 같은 지문에서도 뽑는다 — 형태는 그대로 다섯', fewPassages.parts.IV.length === 5 && new Set(ivPassagesOf(fewPassages)).size === 3 && new Set(ivFormsOf(fewPassages)).size === 5,
  fewPassages.parts.IV.map((r) => `${r.id}(${verbForm(r.surface, r.headword)}·지문${r.passageNo})`).join(' '))
check('먼저 고른 셋은 서로 다른 지문이다', new Set(ivPassagesOf(fewPassages).slice(0, 3)).size === 3)
// 어느 지문인지 모르는 줄에는 걸지 않는다
const noPassage = allocate(['base', 'third', 'ing', 'ed', 'irregular'].map((form, i) => ({ ...verbAt(`k${i}`, stemOf(421 + i), form, undefined) })))
check('출처가 없는 단어장은 그대로 다섯을 고른다', noPassage.parts.IV.length === 5 && new Set(ivFormsOf(noPassage)).size === 5)
// 지문이 하나뿐인 단어장 — 이어 뽑을 때 이미 있는 형태를 또 집지 않는다
const onePassage = allocate(['base', 'base', 'third', 'ing', 'ed', 'irregular'].map((form, i) => verbAt(`m${i}`, stemOf(431 + i), form, 7)))
check('지문이 하나뿐이어도 형태 다섯을 채운다', onePassage.parts.IV.length === 5 && new Set(ivFormsOf(onePassage)).size === 5, ivFormsOf(onePassage).join())

/* 32. 머리글 표기는 하나 ------------------------------------------ */
console.log('\n[32] 머리글 표기는 하나 — Week 01 꼴 · 꼬리표 빼기 · 제목의 반')
const { weekLabel, buildTestDoc } = await import('../src/lib/exportDocx.js')
// 주차 — 어떻게 적어도 같은 꼴
check('주차는 늘 Week 01 꼴', ['1', '01', ' 1 ', 'week1', 'Week 1', 'WEEK 01', 'wk.1', 'Week_01', '1주차', '1 주차'].every((v) => weekLabel(v) === 'Week 01'),
  ['1', '01', 'week1', 'WEEK 01', 'wk.1', '1주차'].map(weekLabel).join(' | '))
check('두 자리 주차는 그대로', weekLabel('12') === 'Week 12' && weekLabel('week12') === 'Week 12')
check('숫자가 아닌 주차는 적은 대로 · 빈 칸은 빈 값', weekLabel('A') === 'Week A' && weekLabel('3-4') === 'Week 3-4' && weekLabel('') === '' && weekLabel(null) === '')
// 같은 반의 시험지 셋이 Week 01 · Week 2 · Week 3 으로 갈렸다 — 칸에 적은 모양도, 제목에 적힌 모양도 한 꼴로
const sameHead = (pairs) => new Set(pairs.map(([title, head]) => headOf(title, head))).size === 1
check('칸에 어떻게 적어도 머리글이 같다',
  sameHead([['겨울학기 실력반', { year: '2027', week: '2' }], ['겨울학기 실력반', { year: '2027', week: '02' }], ['겨울학기 실력반', { year: '2027', week: 'Week 2' }], ['겨울학기 실력반', { year: '2027', week: '2주차' }]]) &&
    headOf('겨울학기 실력반', { year: '2027', week: '2' }) === JSON.stringify({ lead: '2027 겨울학기 실력반', week: 'Week 02' }), headOf('겨울학기 실력반', { year: '2027', week: '2' }))
check('제목에 어떻게 적혀 있어도 머리글이 같다',
  sameHead([['2027 겨울학기 실력반 Week02', {}], ['2027 겨울학기 실력반 week 2', {}], ['2027 겨울학기 실력반 WEEK_02', {}], ['2027 겨울학기 실력반 2주차', {}], ['2027_겨울학기_실력반_Week02', {}]].slice(0, 4)),
  [['2027 겨울학기 실력반 Week02', {}], ['2027 겨울학기 실력반 week 2', {}], ['2027 겨울학기 실력반 2주차', {}]].map(([t, h]) => headOf(t, h)).join(' / '))
// 단어장 제목 그대로 — 불러오기만 해도 같은 꼴
check('[단어장] 꼬리표는 머리글에 찍지 않는다', headOf('[단어장] 2027 겨울학기 실력반 Week 04', {}) === JSON.stringify({ lead: '2027 겨울학기 실력반', week: 'Week 04' }), headOf('[단어장] 2027 겨울학기 실력반 Week 04', {}))
check('[단어시험] 도 뺀다 · 다른 괄호는 둔다', headOf('[단어시험] 2027 겨울학기 [실력반] Week 4', {}) === JSON.stringify({ lead: '2027 겨울학기 [실력반]', week: 'Week 04' }), headOf('[단어시험] 2027 겨울학기 [실력반] Week 4', {}))
check('완성반 단어장 제목', headOf('2027 겨울학기 완성반 Week01', {}) === JSON.stringify({ lead: '2027 겨울학기 완성반', week: 'Week 01' }) &&
  headOf('2027 겨울학기 완성반 단어학습', { week: '4' }) === JSON.stringify({ lead: '2027 겨울학기 완성반 단어학습', week: 'Week 04' }), headOf('2027 겨울학기 완성반 단어학습', { week: '4' }))
check('꼬리표뿐인 제목은 기본 제목으로', headOf('[단어장]', { year: '2027' }) === JSON.stringify({ lead: '2027 정상JLS 심화단어장 _____반', week: 'Week #' }), headOf('[단어장]', { year: '2027' }))
// 반 — 제목에 있으면 빈칸을 붙이지 않고, 칸을 채우면 그 값을 붙인다
check('제목에 반이 있으면 손으로 쓸 빈칸을 붙이지 않는다', testHeadParts('겨울학기 실력반', { year: '2027' }).lead === '2027 겨울학기 실력반' && testHeadParts('겨울학기 실력반', {}).titleClass === '실력' && testHeadParts('겨울학기 3반', {}).titleClass === '3')
check('반 칸을 채우면 그 값을 붙인다', testHeadParts('겨울학기 실력반', { year: '2027', klass: 'A' }).lead === '2027 겨울학기 실력반 A반')
check('제목에 반이 없으면 빈칸이 남는다', testHeadParts('겨울학기 단어학습', { year: '2027' }).lead === '2027 겨울학기 단어학습 _____반' && testHeadParts('겨울학기 단어학습', {}).titleClass === '')
check('반이 아닌 낱말(후반 · 전반 · 절반)은 반으로 치지 않는다', ['겨울학기 후반', '전반 정리', '절반'].every((t) => testHeadParts(t, { year: '2027' }).lead.endsWith('_____반') && testHeadParts(t, {}).titleClass === ''))
// 정답해설 머리도 같은 표기
const ah32 = answerHeadText('[단어장] 2027 겨울학기 실력반 Week 04', {})
check('정답해설 머리도 같은 표기', ah32 === '2027 겨울학기 실력반 Week 04 — 정답 및 해설' && answerHeadText('겨울학기 실력반', { year: '2027', week: '2' }) === '2027 겨울학기 실력반 Week 02 — 정답 및 해설', ah32)
// 내려받는 시험지 문서
const testDocText = (await mammoth.extractRawText({ buffer: await Packer.toBuffer(buildTestDoc({ title: '[단어장] 2027 겨울학기 실력반 Week 04', head: { year: '2026', klass: '', week: '' }, partI: [], partINotes: [], partIV: { items: [], choices: [] }, partIVTexts: [], gen: { byPart: {}, choices: {} } })) })).value.replace(/\s+/g, ' ')
check('시험지 문서의 머리글 — 2027 겨울학기 실력반 · Week 04', testDocText.includes('2027 겨울학기 실력반') && testDocText.includes('Week 04') && !testDocText.includes('[단어장]') && !testDocText.includes('_____반') && !testDocText.includes('2026'), testDocText.slice(0, 90))

/* 33. 배정 — 빠진 지문부터 ------------------------------------------- */
console.log('\n[33] 배정 — 같은 조건이면 빠진 지문의 말부터, 그래도 남으면 지문 이름을 알린다')
const { missedPassages } = await import('../src/lib/quizAllocate.js')
/** 명사만 든 단어장 — 지문마다 size 줄. PART VI(5) · I(10)만 채워진다. 시드 없이(단어장 순서대로) 배정해 순서를 눈으로 따라갈 수 있다 */
const nounBook = (sizes, change = (row) => row) =>
  sizes.flatMap((size, p) => Array.from({ length: size }, (_, k) => change({ ...capRow(`m${p + 1}-${k}`, stemOf(400 + p * 12 + k), '명', p + 1), passageLabel: `M-${p + 1}` })))
const labelsOf = (list) => list.map((r) => r.passageLabel).join()
const evenBook = nounBook([5, 5, 5, 5, 5, 5, 5, 5])
const even = allocate(evenBook)
check('PART VI — 한 번에 고르는 다섯도 빠진 지문에서 하나씩', labelsOf(even.parts.VI) === 'M-1,M-2,M-3,M-4,M-5', labelsOf(even.parts.VI))
check('PART I — 아직 문항이 없는 지문 셋의 말을 먼저 고른다', labelsOf(even.parts.I.slice(0, 3)) === 'M-6,M-7,M-8', labelsOf(even.parts.I))
check('그 뒤는 단어장 순서대로 · 지문 상한 안에서', even.parts.I.slice(3).map((r) => r.id).join() === 'm1-1,m1-2,m2-1,m2-2,m3-1,m3-2,m4-1', even.parts.I.slice(3).map((r) => r.id).join())
check('여덟 지문이 모두 나온다 — 알릴 지문이 없다', missedPassages(evenBook, even.parts).length === 0, missedPassages(evenBook, even.parts).join())
check('빠진 지문의 이름은 단어장 순서대로', missedPassages(evenBook, { I: evenBook.filter((r) => !['M-7', 'M-2'].includes(r.passageLabel)) }).join() === 'M-2,M-7')
const unlabeled = evenBook.map((r) => ({ ...r, passageLabel: '' }))
check('출처 칸이 없으면 지문 번호가 이름이다', missedPassages(unlabeled, { I: unlabeled.filter((r) => r.passageNo !== 3) }).join() === '3')

// PART 별 선호보다 뒤 — 넷째 지문의 말이 모두 하이픈 조어면(PART VI · I 이 미루는 말) 그 지문을 채우려고 조어를 앞당기지 않는다
const compoundBook = nounBook([10, 10, 10, 3], (row) => (row.passageNo === 4 ? { ...row, headword: `${row.headword}-made`, surface: `${row.headword}-made` } : row))
const compound = allocate(compoundBook)
check('PART 별 선호가 먼저 — 미루는 말뿐인 지문은 빠진 채로 둔다 (35문항 가운데 채운 15문항에 없다)',
  compound.parts.VI.length === 5 && compound.parts.I.length === 10 && ![...compound.parts.VI, ...compound.parts.I].some((r) => r.passageNo === 4), labelsOf([...compound.parts.VI, ...compound.parts.I]))
check('그래도 남은 지문은 이름을 알린다', missedPassages(compoundBook, compound.parts).join() === 'M-4', missedPassages(compoundBook, compound.parts).join())
const plainFourth = nounBook([10, 10, 10, 3])
check('같은 조건의 말이면 넷째 지문도 나온다', missedPassages(plainFourth, allocate(plainFourth).parts).length === 0 && allocate(plainFourth).parts.VI.some((r) => r.passageNo === 4))

// 어족보다 뒤 — 넷째 지문의 하나뿐인 말이 이미 뽑은 말과 같은 어족이면 뽑지 않는다
const kinBook = nounBook([10, 10, 10, 1], (row) => (row.passageNo === 4 ? { ...row, headword: `un${stemOf(400)}`, surface: `un${stemOf(400)}` } : row))
const kin = allocate(kinBook)
check('어족이 먼저 — 이미 뽑은 말과 같은 어족뿐인 지문은 빠진 채로 둔다',
  picked(kin).some((r) => r.headword === stemOf(400)) && !picked(kin).some((r) => r.passageNo === 4) && missedPassages(kinBook, kin.parts).join() === 'M-4', picked(kin).map((r) => r.headword).join())

// 지문 상한보다 뒤 — 빠진 지문의 첫 문항은 상한(표제어 수의 절반, 올림)에 걸릴 일이 없다. 섞어 배정해도 다른 규칙은 그대로다
for (const { n, book } of BOOKS) {
  let missedTotal = 0, withMissed = 0, broken = 0
  for (const seed of SEEDS) {
    const a = allocate(book, { seed })
    const missed = missedPassages(book, a.parts)
    missedTotal += missed.length
    if (missed.length) withMissed += 1
    if (!a.ok || picked(a).length !== 35 || overCap(book, a).length || lonePos(a.parts.VI) || new Set(ivPassagesOf(a)).size !== 5) broken += 1
  }
  // 80줄은 지문 15개 · 100줄은 지문 24개 — 섞기만 하던 때는 평균 0.38개 · 4.14개가 빠졌다 (같은 단어장 · 같은 시드로 잼)
  check(`${n}줄 — 빠진 지문이 거의 없다 (200번 배정에 평균 ${(missedTotal / SEEDS.length).toFixed(2)}개)`, missedTotal / SEEDS.length <= (n === 80 ? 0.05 : 0.5), `빠진 지문이 있는 시험지 ${withMissed}`)
  check(`${n}줄 — 35문항 · 지문 상한 · PART IV 다섯 지문 · PART VI 품사는 그대로`, broken === 0, `어긋난 시험지 ${broken}`)
  const unknownBook = book.map((r) => ({ ...r, passageNo: '', passageLabel: '' }))
  check(`${n}줄 — 출처가 없는 단어장은 이 규칙을 건너뛴다 (알릴 지문도 없다)`, SEEDS.slice(0, 30).every((seed) => allocate(unknownBook, { seed }).ok && missedPassages(unknownBook, allocate(unknownBook, { seed }).parts).length === 0))
}

/* 34. PART I 채점 참고 — 낱말 수가 같은 단어장 유의어 ----------------- */
console.log('\n[34] PART I 채점 참고 — 단어장 유의어가 낱말 수까지 들어맞는 어구 문항을 빠뜨리지 않는다')
const { rivalSynonymWords } = await import('../src/lib/quizRules.js')
const phraseRow = (id, headword, meaning, ...synonyms) => ({ id, headword, pos: '구', meaning, synonyms: synonyms.map((word) => ({ word })) })
check('낱말 수가 같은 단어장 유의어만 고른다',
  rivalSynonymWords(phraseRow('p', 'zora up', '뜻', 'zorb over', 'zorc', 'zord in full', ' zore  down ')).join() === 'zorb over,zore  down' && rivalSynonymWords({ headword: 'zora' }).length === 0,
  rivalSynonymWords(phraseRow('p', 'zora up', '뜻', 'zorb over', 'zorc', 'zord in full', ' zore  down ')).join())
// 어구 둘(유의어가 낱말 수까지 같은 것 · 다른 것) · 한 낱말 둘(유의어가 있는 것 · 뜻이 쉼표로 둘인 것)
const rivalRows = [
  phraseRow('r1', 'zora up', '뜻 하나', 'zorb over', 'zorc down', 'zord'),
  phraseRow('r2', 'zore up', '뜻 둘', 'zorf', 'zorg in full'),
  { id: 'r3', headword: 'zorh', pos: '동', meaning: '뜻 셋, 뜻 넷', synonyms: [{ word: 'zori' }] },
  phraseRow('r4', 'zorj up', '뜻 다섯', 'zork over'),
]
const rivalI = buildPartI(rivalRows)
check('문항 재료 — 여러 낱말 정답에만 낱말 수가 같은 유의어를 싣는다 (한 낱말 정답은 싣지 않는다)',
  rivalI.map((q) => q.rivals.join('+')).join('|') === 'zorb over+zorc down|||zork over', rivalI.map((q) => q.rivals.join('+')).join('|'))
const wordsOfNote = (n) => n.others.map((o) => o.word).join(' · ')
const noCheck = partOneNotes(undefined, rivalI)
check('(가) AI 점검이 없어도 싣는다 — 어구 두 문항', noCheck.map((n) => `${n.no}:${wordsOfNote(n)}`).join('|') === '1:zorb over · zorc down|4:zork over', noCheck.map((n) => `${n.no}:${wordsOfNote(n)}`).join('|'))
check('(가) 코드가 채운 말은 먼저 쓸 말(likely)이 아니고, 어디서 왔는지 적혀 있다', noCheck.every((n) => !n.likely && !n.suggestion && n.others.every((o) => o.checked === false && o.why.includes('단어장 유의어'))))
check('(가) AI 점검이 실패했어도 싣는다', partOneNotes({ error: '시간 초과' }, rivalI).length === 2)
// 점검이 한 말은 올리고(대소문자 · 굴절형이 달라도 같은 말) 한 말은 빠뜨렸다. 한 낱말 문항에는 점검만 말을 올린다
const partCheck = { items: [
  { id: 'r1', others: [{ word: 'Zorb overs', likely: false, why: '같은 뜻' }, { word: 'zorz out', likely: false, why: '흔히 씀' }], prompt: '' },
  { id: 'r2', others: [], prompt: '' },
  { id: 'r3', others: [{ word: 'zori', likely: false, why: '뜻 넷에 그대로' }], prompt: '' },
  { id: 'r4', others: [], prompt: '' },
] }
const mergedNotes = partOneNotes(partCheck, rivalI)
check('(가) 점검이 이미 올린 말은 한 번만 — 빠뜨린 말만 더한다', wordsOfNote(mergedNotes[0]) === 'Zorb overs · zorz out · zorc down' && mergedNotes[0].others.map((o) => o.checked).join() === 'true,true,false', wordsOfNote(mergedNotes[0]))
check('(가) 점검이 아무것도 올리지 않은 어구 문항도 실린다 · 한 낱말 문항은 점검이 올린 것만', mergedNotes.map((n) => n.no).join() === '1,3,4' && wordsOfNote(mergedNotes[1]) === 'zori' && wordsOfNote(mergedNotes[2]) === 'zork over', mergedNotes.map((n) => `${n.no}:${wordsOfNote(n)}`).join('|'))
const gradingOf = async (notes, partI = rivalI) => {
  const text = await answerDocText({ partI, partINotes: notes })
  return text.includes('채점 참고') ? text.slice(text.indexOf('채점 참고')) : ''
}
const countOf34 = (text, piece) => text.split(piece).length - 1
const noCheckDoc = await gradingOf(noCheck)
check('(가) 정답해설 — "○○ 도 뜻 에 들어맞는다 — 정답으로 인정할지 정해 둘 것"',
  noCheckDoc.includes('1. zora up zorb over · zorc down 도 "뜻 하나" 에 들어맞는다 — 정답으로 인정할지 정해 둘 것') && noCheckDoc.includes('4. zorj up zork over 도 "뜻 다섯" 에 들어맞는다 — 정답으로 인정할지 정해 둘 것'), noCheckDoc.slice(0, 200))
const mergedDoc = await gradingOf(mergedNotes)
check('(가) 정답해설 — 점검이 올린 말과 한 줄에 모은다 (문항마다 한 줄)',
  mergedDoc.includes('1. zora up Zorb overs · zorz out · zorc down 도 "뜻 하나" 에 들어맞는다') && countOf34(mergedDoc, '1. zora up') === 1 && countOf34(mergedDoc.toLowerCase(), 'zorb over') === 1, mergedDoc.slice(0, 200))
check('(가) 단어장 유의어가 없는 어구 문항 · 낱말 수가 다른 유의어뿐인 문항은 채점 참고에 없다', !noCheckDoc.includes('zore up') && !noCheckDoc.includes('zorh'))
// 뜻을 좁힌 문항 — 점검이 올린 말은 좁힌 뜻에 맞지 않고, 점검이 올리지 않은 단어장 유의어는 따로 알린다
const narrowedI = buildPartI(rivalRows, 1, { r1: '좁힌 뜻' })
const narrowedDoc = await gradingOf(partOneNotes(partCheck, narrowedI, { r1: '좁힌 뜻' }), narrowedI)
check('(가) 뜻을 좁힌 문항 — 점검이 올린 말은 "맞지 않는다", 빠뜨린 단어장 유의어는 "들어맞는다" 로 따로',
  narrowedDoc.includes('1. zora up 뜻을 "좁힌 뜻" 로 좁혔다 — Zorb overs · zorz out 는 이 뜻에 맞지 않는다') && narrowedDoc.includes('1. zora up zorc down 도 "좁힌 뜻" 에 들어맞는다 — 정답으로 인정할지 정해 둘 것'), narrowedDoc.slice(0, 260))
const onlyRivalDoc = await gradingOf(partOneNotes(undefined, narrowedI, { r1: '좁힌 뜻' }), narrowedI)
check('(가) 뜻을 좁혔는데 점검이 올린 말이 없으면 빈 "좁혔다" 줄을 만들지 않는다', !onlyRivalDoc.includes('좁혔다') && onlyRivalDoc.includes('1. zora up zorb over · zorc down 도 "좁힌 뜻" 에 들어맞는다'), onlyRivalDoc.slice(0, 200))
// (나) 점검 프롬프트 — 뜻이 쉼표로 여럿이면 뜻마다 따로, 한 뜻에 들어맞는 단어장 유의어는 반드시
const multiPrompt = buildPartICheckPrompt({ items: payloadsOf({ ...plain.parts, I: rivalRows }).I.items })
check('(나) 프롬프트 — 뜻이 쉼표로 여럿이면 뜻마다 따로 본다', multiPrompt.includes('우리말 뜻이 쉼표로 여럿이면 뜻마다 따로 본다') && multiPrompt.includes('한 뜻에 그대로 들어맞고 낱말 수도 정답과 같으면** others 에 반드시 적는다'))
check('(나) 프롬프트 — 문항마다 우리말 뜻(쉼표째) · 정답 · 단어장 유의어가 실린다', multiPrompt.includes('우리말: 뜻 셋, 뜻 넷  → 정답 zorh (동)  · 단어장 유의어: zori') && multiPrompt.includes('우리말: 뜻 하나 (2)  → 정답 zora up (구)  · 단어장 유의어: zorb over, zorc down, zord'))
check('(가)(나) 검수에서 걸린 낱말은 프롬프트에 없다', !/culminat|conclude|choral|ensemble|at large|in general/i.test(multiPrompt))
// 80줄 · 100줄 단어장 — 어구마다 낱말 수가 같은 유의어를 달아 PART I 에 그런 문항이 들게 한다
const twinOf = (headword) => headword.split(' ').map((w, k) => (k === 0 ? `${w}x` : w)).join(' ')
for (const { n, book } of BOOKS) {
  const rivalBook = book.map((r) => (r.pos === '구' ? { ...r, synonyms: [{ word: twinOf(r.headword) }, { word: 'solo' }] } : r))
  const a = allocate(rivalBook, { seed: n })
  const partI34 = buildPartI(a.parts.I)
  const withRival = partI34.filter((q) => q.rivals.length)
  check(`${n}줄 — PART I 어구 문항 ${withRival.length}개에 낱말 수가 같은 단어장 유의어`, a.ok && withRival.length >= 1 && withRival.every((q) => q.answer.includes(' ') && q.rivals.join() === twinOf(q.answer)) && partI34.filter((q) => !q.answer.includes(' ')).every((q) => q.rivals.length === 0))
  const doc34 = await gradingOf(partOneNotes(undefined, partI34), partI34)
  check(`${n}줄 — 점검 없이도 채점 참고에 문항마다 한 줄`, withRival.every((q) => countOf34(doc34, `${q.no}. ${q.answer} ${twinOf(q.answer)} 도 "${q.meaning}" 에 들어맞는다 — 정답으로 인정할지 정해 둘 것`) === 1), doc34.slice(0, 160))
  // 점검이 그 말을 모두 올린 경우 — 그대로 한 줄
  const raised = { items: partI34.map((q) => ({ id: q.rowId, others: q.rivals.map((word) => ({ word, likely: false, why: '같은 뜻' })), prompt: '' })) }
  const doc34b = await gradingOf(partOneNotes(raised, partI34), partI34)
  check(`${n}줄 — 점검이 같은 말을 올렸으면 한 줄만`, withRival.every((q) => countOf34(doc34b, twinOf(q.answer)) === 1) && partOneNotes(raised, partI34).every((note) => note.others.every((o) => o.checked)))
  // 생성 흐름 — PART I 점검 응답이 비어도 시험지는 만들어지고(새 호출 없음), 채점 참고는 화면이 partOneNotes 로 만든다
  const flow34 = await withFetch([{ items: partI34.map((q) => ({ id: q.rowId, others: [], prompt: '' })) }], () => generateQuizParts({ parts: a.parts, model: 'm', effort: 'e', only: ['I'] }))
  check(`${n}줄 — 생성: PART I 점검 호출은 한 번 그대로, 점검이 빈손이어도 채점 참고에 ${withRival.length}문항`, flow34.sent.length === 1 && flow34.sent[0].part === 'I' && partOneNotes(flow34.out.byPart.I.result, partI34).length === withRival.length, `호출 ${flow34.sent.length}`)
}

/* 35. PART I "(지문 원문)도 정답" — 자리 말을 모두 채운 꼴만 --------- */
console.log('\n[35] PART I 지문 원문 줄 — 저장된 형태도 자리 말을 모두 채운 꼴일 때만 싣는다')
// 저장된 형태(surface)가 표제어와 다르고 출처 문장에 있어도, 자리 말이 빠졌으면 싣지 않는다
check('수동태라 자리 말이 빠진 꼴 — 낱말 수가 표제어보다 적다',
  formOf('regard A as B', 'He was regarded as a hero.', 'regarded as') === '' && formOf('take A for granted', 'Clean water is taken for granted.', 'taken for granted') === '' && formOf('set A apart', 'The house was set apart from the rest.', 'set apart') === '',
  [formOf('regard A as B', 'He was regarded as a hero.', 'regarded as'), formOf('take A for granted', 'Clean water is taken for granted.', 'taken for granted')].join('|'))
check('수동태 앞머리(be · have been)까지 저장돼 낱말 수가 같아도 싣지 않는다',
  formOf('take A for granted', 'Clean water is taken for granted.', 'is taken for granted') === '' && formOf('set A apart', 'The house was set apart from the rest.', 'was set apart') === '' && formOf('hold A accountable', 'He has been held accountable.', 'has been held accountable') === '',
  [formOf('take A for granted', 'Clean water is taken for granted.', 'is taken for granted'), formOf('hold A accountable', 'He has been held accountable.', 'has been held accountable')].join('|'))
check('한 낱말만 저장된 꼴 · 자리 말이 뒤로 밀린 꼴', formOf('turn A into B', 'They kept turning waste into fuel.', 'turning') === '' && formOf('take A into account', 'The plan takes into account the cost.', 'takes into account') === '')
check('자리 말이 아닌 낱말이 빠진 꼴 · 낱말이 끼어든 꼴', formOf('keep A at bay', 'They kept them at home.', 'kept them at') === '' && formOf("find one's footing", 'They find their own footing.', 'find their own footing') === '',
  [formOf('keep A at bay', 'They kept them at home.', 'kept them at'), formOf("find one's footing", 'They find their own footing.', 'find their own footing')].join('|'))
// 채운 꼴은 그대로 싣는다 — 양끝의 "아무 말" 자리, 불규칙 변화, be 로 시작하는 표제어도
check('채운 꼴 — 양끝이 "아무 말" 자리여도 저장된 형태가 채웠으면 싣는다', formOf('regard A as B', 'They regard him as a hero.', 'regard him as a hero') === 'regard him as a hero' && formOf('turn A into B', 'They turned waste into fuel.', 'turned waste into fuel') === 'turned waste into fuel')
check('채운 꼴 — 맨 앞 동사의 불규칙 변화(took · held · made)',
  formOf('take A for granted', 'They took it for granted.', 'took it for granted') === 'took it for granted' && formOf("hold one's ground", 'They held their ground.', 'held their ground') === 'held their ground' && formOf("make it one's business", 'They made it their business.', 'made it their business') === 'made it their business',
  formOf('take A for granted', 'They took it for granted.', 'took it for granted'))
check('채운 꼴 — be · have 로 시작하는 표제어', formOf('be beside oneself', 'She was beside herself.', 'was beside herself') === 'was beside herself' && formOf('have A in common', 'They had little in common.', 'had little in common') === 'had little in common',
  [formOf('be beside oneself', 'She was beside herself.', 'was beside herself'), formOf('have A in common', 'They had little in common.', 'had little in common')].join('|'))
check('맨 앞 낱말이 첫 글자도 다르면 그 동사의 꼴로 보지 않는다', formOf("hold one's ground", 'They kept their ground.', 'kept their ground') === '')
check('저장된 형태가 채운 꼴이 아니어도, 출처 문장에 채운 꼴이 따로 있으면 그것을 싣는다',
  formOf('set A apart', 'It was set apart, and its colors set the old bridge apart from the rest.', 'set apart') === 'set the old bridge apart', formOf('set A apart', 'It was set apart, and its colors set the old bridge apart from the rest.', 'set apart'))
// 문항 · 정답해설 — 자리 말이 빠진 꼴은 채점 참고에 실리지 않는다
const passiveRow = { id: 'ps1', headword: 'regard A as B', surface: 'regarded as', sentence: 'He was regarded as a hero.', pos: '구', meaning: '뜻 가' }
const filledRow = { id: 'ps2', headword: 'take A for granted', surface: 'took it for granted', sentence: 'They took it for granted.', pos: '구', meaning: '뜻 나' }
const slotI = buildPartI([passiveRow, filledRow])
check('PART I 문항 — 빠진 꼴은 original 이 비고, 채운 꼴은 실린다', slotI[0].original === '' && slotI[1].original === 'took it for granted', slotI.map((q) => q.original).join('|'))
const slotDoc = await answerDocText({ partI: slotI })
check('정답해설 — 채운 꼴만 "(지문 원문)도 정답"', slotDoc.includes('2. take A for granted took it for granted(지문 원문)도 정답') && !slotDoc.includes('regarded as') && slotDoc.split('지문 원문').length === 2, slotDoc.slice(slotDoc.indexOf('채점 참고'), slotDoc.indexOf('채점 참고') + 110))
check('정답해설 — 빠진 꼴뿐이면 채점 참고가 없다', !(await answerDocText({ partI: buildPartI([passiveRow]) })).includes('채점 참고'))
for (const { n, book } of BOOKS) {
  const slotRows = book.filter((r) => hasSlot(r.headword))
  // 채운 말을 뺀 형태로 저장된 단어장 — hold their vex… → hold vex… (출처 문장에도 그렇게 나온다)
  const dropFiller = (r) => {
    const surface = r.surface.split(' ').filter((w) => !['their', 'themselves'].includes(w)).join(' ')
    return { ...r, surface, sentence: `They ${surface} there.` }
  }
  check(`${n}줄 — 자리 말 표제어 ${slotRows.length}개: 채운 꼴은 그대로 싣고, 채운 말이 빠진 꼴은 싣지 않는다`,
    slotRows.every((r) => passageForm(r) === r.surface) && slotRows.every((r) => dropFiller(r).surface !== r.surface && passageForm(dropFiller(r)) === ''),
    slotRows.slice(0, 2).map((r) => `${dropFiller(r).surface}→"${passageForm(dropFiller(r))}"`).join(' · '))
  const partI35 = buildPartI(slotRows.map(dropFiller))
  check(`${n}줄 — 채운 말이 빠진 꼴뿐이면 PART I 문항에도 정답해설에도 지문 원문 줄이 없다`, partI35.every((q) => q.original === '') && !(await answerDocText({ partI: partI35 })).includes('지문 원문'))
}

/* 36. PART II 오답 보기 — 정답의 단어장 유의어 · 파생어 금지 ---------- */
console.log('\n[36] PART II 오답 보기 — 정답의 단어장 유의어 · 파생어는 끼워 넣는 보기로 쓰지 않는다')
const { buildPartIIPrompt } = await import('../server/quizPrompts.js')
const iiIssues = (result, payload) => checkPart('II', result, payload).filter((x) => x.includes('distractor'))
/** 재료(payload.II)로 AI 가 낼 법한 PART II — 풀이는 12단어, 끼워 넣는 보기만 바꿔 가며 본다 */
const fakeII = (payload, word) => ({
  definitions: payload.items.map((it) => ({ id: it.id, headword: it.headword, definition: 'showing a quality that people notice quickly in most ordinary daily situations' })),
  distractor: { word, reason: '가까운 뜻' },
})
const iiRows = [
  { ...capRow('ii1', stemOf(501), '형', 1, [`${stemOf(511)}`, `${stemOf(512)}`]), derivatives: [{ word: `${stemOf(501)}ness`, pos: '명' }] },
  capRow('ii2', stemOf(502), '부', 2),
]
const iiPayload = payloadsOf({ ...plain.parts, II: iiRows }).II
check('재료 — 정답마다 단어장 유의어 · 파생어를 함께 넘긴다 (품사 꼬리 없이 낱말만)',
  iiPayload.items[0].synonyms.join() === `${stemOf(511)},${stemOf(512)}` && iiPayload.items[0].derivatives.join() === `${stemOf(501)}ness` && iiPayload.items[1].synonyms.length === 0 && iiPayload.items[1].derivatives.length === 0, JSON.stringify(iiPayload.items[0]))
const iiPrompt = buildPartIIPrompt(iiPayload)
check('프롬프트 — 단어마다 "distractor 로 쓰지 말 말" 에 유의어 · 파생어', iiPrompt.includes(`${stemOf(501)} (형) — 단어장 뜻: 뜻 ii1\n   distractor 로 쓰지 말 말: ${stemOf(511)}, ${stemOf(512)}, ${stemOf(501)}ness`), iiPrompt.slice(iiPrompt.indexOf('## 대상 단어'), iiPrompt.indexOf('## 대상 단어') + 160))
check('프롬프트 — "이 말들은 distractor 로 쓰지 마라"', iiPrompt.includes('대상 단어의 단어장 유의어 · 파생어는 쓰면 안 된다') && iiPrompt.includes('이 말들은 distractor 로 쓰지 마라'))
check('프롬프트 — 유의어 · 파생어 칸이 빈 단어는 줄이 없다', iiPrompt.split('distractor 로 쓰지 말 말:').length === 2 && iiPrompt.includes(`2. id=ii2  ${stemOf(502)} (부) — 단어장 뜻: 뜻 ii2\n\n## 출력 형식`))
const oldIIPayload = { items: iiRows.map((r) => ({ id: r.id, headword: r.headword, pos: r.pos, meaning: r.meaning })) }
check('프롬프트 — 유의어 · 파생어를 넘기지 않던 예전 재료도 그대로 만든다', !buildPartIIPrompt(oldIIPayload).includes('distractor 로 쓰지 말 말:') && buildPartIIPrompt(oldIIPayload).includes(`2. id=ii2  ${stemOf(502)}`))
check('프롬프트 — 검수에서 걸린 낱말은 없다', !/accumulat|acquire/i.test(iiPrompt))
const synHit = iiIssues(fakeII(iiPayload, stemOf(512)), iiPayload)
check('검사 — 끼워 넣은 보기가 정답의 단어장 유의어면 짚는다', synHit.length === 1 && synHit[0] === `distractor(${stemOf(512)}) 가 정답 ${stemOf(501)} 의 단어장 유의어`, synHit.join(' · '))
const derHit = iiIssues(fakeII(iiPayload, `${stemOf(501)}ness`), iiPayload)
check('검사 — 정답의 단어장 파생어여도 짚는다', derHit.length === 1 && derHit[0] === `distractor(${stemOf(501)}ness) 가 정답 ${stemOf(501)} 의 단어장 파생어`, derHit.join(' · '))
check('검사 — 굴절형 · 대소문자만 다른 말도 같은 말로 본다', iiIssues(fakeII(iiPayload, `${stemOf(511)}s`.toUpperCase()), iiPayload).length === 1)
check('검사 — 단어장에 없는 말이면 걸리지 않는다', iiIssues(fakeII(iiPayload, stemOf(520)), iiPayload).length === 0, iiIssues(fakeII(iiPayload, stemOf(520)), iiPayload).join(' · '))
check('검사 — 정답 자신과 겹치면 예전 줄 하나만', iiIssues(fakeII(iiPayload, stemOf(502)), iiPayload).join() === `distractor(${stemOf(502)}) 가 정답과 겹침`)
check('검사 — 예전 재료(유의어 · 파생어 없음)는 견줄 것이 없어 건너뛴다', iiIssues(fakeII(oldIIPayload, stemOf(512)), oldIIPayload).length === 0)
for (const { n, book } of BOOKS) {
  const a = allocate(book, { seed: n })
  const payload = payloadsOf(a.parts).II
  const withSyn = payload.items.find((it) => it.synonyms.length)
  const withDer = payload.items.find((it) => it.derivatives.length)
  check(`${n}줄 — PART II 재료 다섯 단어에 단어장 유의어 · 파생어가 실린다`, payload.items.length === 5 && Boolean(withSyn) && Boolean(withDer) && buildPartIIPrompt(payload).includes(`distractor 로 쓰지 말 말: ${[...withSyn.synonyms, ...withSyn.derivatives].join(', ')}`))
  check(`${n}줄 — 유의어를 보기로 내면 짚는다`, iiIssues(fakeII(payload, withSyn.synonyms[0]), payload).join() === `distractor(${withSyn.synonyms[0]}) 가 정답 ${withSyn.headword} 의 단어장 유의어`, iiIssues(fakeII(payload, withSyn.synonyms[0]), payload).join(' · '))
  check(`${n}줄 — 파생어를 보기로 내면 짚는다`, iiIssues(fakeII(payload, withDer.derivatives[0]), payload).join() === `distractor(${withDer.derivatives[0]}) 가 정답 ${withDer.headword} 의 단어장 파생어`, iiIssues(fakeII(payload, withDer.derivatives[0]), payload).join(' · '))
  check(`${n}줄 — 다른 말이면 PART II 검사가 깨끗하다`, checkPart('II', fakeII(payload, 'qqrrssk'), payload).length === 0, checkPart('II', fakeII(payload, 'qqrrssk'), payload).join(' · '))
  // 생성 흐름 — 호출은 한 번 그대로이고(다시 만들지 않는다), 걸린 것은 그 PART 의 검사 목록에 뜬다
  const flow36 = await withFetch([fakeII(payload, withSyn.synonyms[0])], () => generateQuizParts({ parts: a.parts, model: 'm', effort: 'e', only: ['II'] }))
  check(`${n}줄 — 생성: 호출 한 번 · 다시 만들지 않고 노란 줄로만 알린다`,
    flow36.sent.length === 1 && flow36.sent[0].part === 'II' && flow36.sent[0].payload.items.every((it) => Array.isArray(it.synonyms) && Array.isArray(it.derivatives)) && flow36.out.byPart.II.issues.join() === `distractor(${withSyn.synonyms[0]}) 가 정답 ${withSyn.headword} 의 단어장 유의어` && flow36.out.byPart.II.result.distractor.word === withSyn.synonyms[0],
    flow36.out.byPart.II.issues.join(' · '))
}

/* 37. PART III 단순 -ly 파생 — 반대 방향도 --------------------------- */
console.log('\n[37] PART III 단순 -ly 파생 — 표제어가 -ly 부사이고 정답이 -ly 만 뗀 말이어도 같은 것으로 본다')
const { lyOnly: isLyOnly } = await import('../src/lib/quizRules.js')
check('-ly 만 붙인 꼴을 알아본다 — 철자가 바뀌는 꼴도', [['abruptly', 'abrupt'], ['readily', 'ready'], ['simply', 'simple'], ['basically', 'basic'], ['truly', 'true'], ['fully', 'full']].every(([adverb, base]) => isLyOnly(adverb, base)))
check('-ly 만 붙인 꼴이 아니다 — 방향이 반대 · 다른 어미 · 같은 말 · 빈 값', ![['abrupt', 'abruptly'], ['abruptly', 'abruptness'], ['reply', 'rely'], ['abruptly', 'abruptly'], ['abruptly', ''], ['', 'abrupt']].some(([adverb, base]) => isLyOnly(adverb, base)))
const lyHead = (headword, pos, ...derivatives) => onlyLyAdverbs({ headword, pos, derivatives: derivatives.map(([word, dpos]) => ({ word, pos: dpos })) })
check('배정 — 표제어가 -ly 부사이고 파생어가 -ly 만 뗀 말뿐이면 미루는 말이다', lyHead('abruptly', '부', ['abrupt', '형']) && lyHead('readily', '부', ['ready', '형']) && lyHead('abruptly', '', ['abrupt']))
check('배정 — 다른 어미의 파생어가 하나라도 있거나, 표제어가 부사가 아니면 미루지 않는다',
  !lyHead('abruptly', '부', ['abrupt', '형'], ['abruptness', '명']) && !lyHead('friendly', '형', ['friend', '명']) && !lyHead('abruptly', '부'))
check('배정 — 예전 방향(-ly 부사뿐)은 그대로', lyHead('abrupt', '형', ['abruptly', '부']) && !lyHead('abrupt', '형', ['abruptly', '부'], ['abruptness', '명']))
check('파생 방식 셈 — -ly 만 뗀 후보는 다른 후보가 있으면 뺀다 (하나뿐이면 그것을 센다)',
  [...answerKinds('abruptly', ['abrupt', 'abruptness (명)'])].join() === [...answerKinds('abruptly', ['abruptness'])].join() && answerKinds('abruptly', ['abrupt (형)']).size === 1,
  [...answerKinds('abruptly', ['abrupt', 'abruptness (명)'])].join())
const lyIssues = (headword, answer) => checkPart('III', { items: [{ id: 'x', kind: 'derivative', left: 'a', right: 'b', headword, answer, hint: '' }] }).filter((x) => x.includes('단순 -ly'))
check('검사 — 표제어에서 -ly 만 뗀 정답을 짚는다', lyIssues('abruptly', 'abrupt').join() === 'abruptly — 정답이 단순 -ly 파생(abrupt · 표제어에서 -ly 만 뗀 꼴)', lyIssues('abruptly', 'abrupt').join())
check('검사 — 철자가 바뀌는 꼴도 짚는다 (readily · simply · basically)', lyIssues('readily', 'ready').length === 1 && lyIssues('simply', 'simple').length === 1 && lyIssues('basically', 'basic').length === 1)
check('검사 — 예전 방향은 예전 글 그대로, 한 문항에 한 줄만', lyIssues('abrupt', 'abruptly').join() === 'abrupt — 정답이 단순 -ly 파생(abruptly)')
check('검사 — -ly 표제어라도 다른 어미의 정답이면 짚지 않는다', lyIssues('abruptly', 'abruptness').length === 0 && lyIssues('supply', 'supplier').length === 0)
const iiiPrompt37 = buildPartIIIPrompt({ derivative: [], synonym: [], antonym: [] })
check('프롬프트 — 반대 방향도 고르지 말 것 · 검수에서 걸린 낱말은 없다', iiiPrompt37.includes('반대 방향도 같다 — 표제어가 -ly 부사이면') && iiiPrompt37.includes('-ly 만 뗀 형용사는 고르지 마라') && !/interrogativ/i.test(iiiPrompt37))
for (const { n, book } of BOOKS) {
  // 부사 표제어를 -ly 꼴로 바꾸고 파생어를 -ly 만 뗀 형용사 하나로 — 예전에는 미루지 않던 말이다
  const reverseBook = book.map((r) => (r.pos === '부' ? { ...r, headword: `${r.headword}ly`, surface: `${r.headword}ly`, sentence: `They saw ${r.headword}ly there.`, derivatives: [{ word: r.headword, pos: '형' }] } : r))
  const reverseRows = reverseBook.filter((r) => r.pos === '부')
  let picked37 = 0, short37 = 0, notOk37 = 0
  for (const seed of SEEDS) {
    const a = allocate(reverseBook, { seed })
    if (!a.ok) notOk37 += 1
    if (a.parts.III.derivative.length !== 2) short37 += 1
    picked37 += a.parts.III.derivative.filter((r) => r.pos === '부').length
  }
  check(`${n}줄 — -ly 만 뗀 파생어뿐인 부사 표제어 ${reverseRows.length}개는 파생어 문항에 들지 않는다 (200번 배정)`, reverseRows.length >= 8 && reverseRows.every(onlyLyAdverbs) && picked37 === 0 && short37 === 0 && notOk37 === 0, `뽑힌 문항 ${picked37} · 못 채움 ${short37}`)
  // 파생어가 달린 말이 그런 부사뿐이면 그 말로 채운다 (미루는 것이지 빼는 것이 아니다) — 받은 뒤 검사가 짚는다
  const onlyReverse = reverseBook.map((r) => (r.pos === '부' ? r : { ...r, derivatives: [] }))
  const forced = allocate(onlyReverse, { seed: n })
  check(`${n}줄 — 파생어가 달린 말이 그런 부사뿐이면 그 말로 두 문항을 채운다`, forced.ok && forced.parts.III.derivative.length === 2 && forced.parts.III.derivative.every((r) => r.pos === '부'))
  const made37 = { items: forced.parts.III.derivative.map((r) => ({ id: r.id, kind: 'derivative', left: 'a', right: 'b', headword: r.headword, answer: r.derivatives[0].word, hint: '' })) }
  check(`${n}줄 — 그렇게 낸 두 문항은 검사가 짚는다`, checkPart('III', made37).filter((x) => x.includes('표제어에서 -ly 만 뗀 꼴')).length === 2, checkPart('III', made37).filter((x) => x.includes('단순 -ly')).join(' · '))
}

/* 38. PART IV — 문장만으로 시제 · 수가 정해지는지 -------------------- */
console.log('\n[38] PART IV — 이 문장만으로는 다른 시제 · 수의 꼴도 맞는 문항을 짚는다 (앞 문장을 붙여 고친다)')
const { partFourOthers, openFormNote } = await import('../src/lib/quizRules.js')
const { buildPartIVFormPrompt: formPrompt38 } = await import('../server/quizPrompts.js')
const ivItems38 = [
  { rowId: 'f1', no: 21, answer: 'zorked', base: 'zork', sentence: 'He zorked the plan wisely.' },
  { rowId: 'f2', no: 22, answer: 'zorks', base: 'zork', sentence: 'Yesterday she zorks it.' },
  { rowId: 'f3', no: 23, answer: 'zorking', base: 'zork', sentence: 'They kept zorking it.' },
]
const prompt38 = formPrompt38({ items: ivItems38.map((it) => ({ id: it.rowId, no: it.no, sentence: it.sentence.replace(it.answer, '_____'), answer: it.answer, base: it.base })) })
check('프롬프트 — 칸 하나(others)를 더해 문장만으로 맞는 다른 꼴을 받는다', prompt38.includes('others — **이 문장만 보고는 정답 말고도 문법상 맞는, 같은 동사의 다른 시제 · 수의 꼴.**') && prompt38.includes('"others": []') && prompt38.includes('others 는 그런 꼴이 없으면 빈 배열이다'))
check('프롬프트 — 형태 근거(form · basis)는 그대로 · 검수에서 걸린 낱말은 없다', prompt38.includes('- form — 정답의 형태 이름') && prompt38.includes('- basis — ') && !/accumulat|portrait|wealth/i.test(prompt38))
const result38 = { items: [
  { id: 'f1', form: '과거형', basis: '시제 단서 없음', others: ['zorks', ' Zorked ', 'zorks', '', 7, 'zork'] },
  { id: 'f2', form: '3인칭 단수 현재', basis: '주어 she 가 단수', others: [] },
  { id: 'f3', form: '동명사', basis: 'kept 뒤' },
] }
const others38 = partFourOthers(result38, ivItems38)
check('다른 꼴이 있는 문항만 — 정답과 같은 글자 · 겹친 말 · 빈 값 · 글자가 아닌 값은 버린다', JSON.stringify(others38) === '{"f1":["zorks","zork"]}', JSON.stringify(others38))
check('그 칸 없이 만든 예전 결과 · 실패한 결과 · 결과가 없으면 짚을 것이 없다',
  Object.keys(partFourOthers({ items: [{ id: 'f1', form: '과거형', basis: 'x' }] }, ivItems38)).length === 0 && Object.keys(partFourOthers(undefined, ivItems38)).length === 0 && Object.keys(partFourOthers({ error: 'x' }, ivItems38)).length === 0)
const open38 = openFormNote(others38.f1)
check('화면 줄 — 문장을 붙이지 않았으면 노란 줄: 앞 문장을 붙이라고 알린다', open38.open === true && open38.text === '이 문장만으로는 zorks · zork 도 문법상 맞습니다 — 앞 문장을 붙여 시제 · 수가 정해지게 하세요.', open38.text)
check('화면 줄 — 지문의 첫 문장이면 뒤 문장 · 다시 배정을 권한다', openFormNote(others38.f1, { atStart: true }).open === true && openFormNote(others38.f1, { atStart: true }).text.includes('앞 문장이 없습니다. 뒤 문장을 붙이거나 배정을 다시'))
check('화면 줄 — 붙일 문장이 아예 없으면(지문 없이 불러온 단어장) 다시 배정하거나 그 꼴을 인정할지 정하라고 알린다',
  openFormNote(others38.f1, { atStart: true, atEnd: true }).open === true && openFormNote(others38.f1, { atStart: true, atEnd: true }).text.includes('붙일 앞뒤 문장이 없습니다. 배정을 다시 하거나, 그 꼴도 정답으로 인정할지'))
const attached38 = openFormNote(others38.f1, { attached: true, atStart: true })
check('화면 줄 — 문장을 붙인 뒤에는 경고를 내리고 확인할 일로 남긴다', attached38.open === false && attached38.text.includes('문장을 붙여 두었습니다') && attached38.text.includes('zorks · zork'), attached38.text)
check('화면 줄 — 다른 꼴이 없는 문항에는 아무 줄도 없다', openFormNote(others38.f2) === null && openFormNote(undefined, { attached: true }) === null && openFormNote([]) === null)
for (const { n, book } of BOOKS) {
  const a = allocate(book, { seed: n })
  const pay = payloadsOf(a.parts)
  const items = buildIV25(a.parts.IV).items
  // AI 가 둘째 문항에만 다른 꼴을 적은 결과 — 형태 이름은 정답 글자에 맞춰 둔다 (불규칙 변화는 견주지 않는다)
  const nameOf = { base: '동사원형', third: '3인칭 단수 현재', ing: '동명사', ed: '과거형', irregular: '과거형' }
  const fakeIV = { items: pay.IV.items.map((it, k) => ({ id: it.id, form: nameOf[verbForm(it.answer, it.base)], basis: '단서', others: k === 1 ? [`${it.base}zz`] : [] })) }
  const flow38 = await withFetch([fakeIV], () => generateQuizParts({ parts: a.parts, model: 'm', effort: 'e', only: ['IV'] }))
  const made38 = flow38.out.byPart.IV
  check(`${n}줄 — 생성: 형태 근거 호출 한 번에 함께 받는다 (호출이 늘지 않는다 · 재료는 출처 문장 그대로)`, flow38.sent.length === 1 && flow38.sent[0].part === 'IV' && flow38.sent[0].payload.items.every((it) => Object.keys(it).join() === 'id,no,sentence,answer,base'), `호출 ${flow38.sent.length}`)
  const got38 = partFourOthers(made38.result, items)
  check(`${n}줄 — 다른 꼴을 적은 문항 하나만 짚는다`, Object.keys(got38).join() === String(items[1].rowId) && got38[items[1].rowId].join() === `${items[1].base}zz`, JSON.stringify(got38))
  check(`${n}줄 — 형태 근거 검사 · 정답해설의 형태 줄은 그대로`, made38.issues.length === 0 && Object.keys(partFourNotes(made38.result)).length === 5, made38.issues.join(' · '))
}

/* 39. PART II 풀이는 단어장 뜻으로 ---------------------------------- */
console.log('\n[39] PART II 풀이는 단어장 뜻으로 — 더 흔한 다른 뜻으로 쓰지 않는다')
const meaningRows = [{ ...capRow('mm1', stemOf(531), '형', 1), meaning: '뜻 가, 뜻 나' }, { ...capRow('mm2', stemOf(532), '부', 2), meaning: '뜻 다' }]
const meaningPayload = payloadsOf({ ...plain.parts, II: meaningRows }).II
const meaningPrompt = buildPartIIPrompt(meaningPayload)
check('재료 — 단어마다 단어장의 우리말 뜻을 넘긴다', meaningPayload.items.map((it) => it.meaning).join('|') === '뜻 가, 뜻 나|뜻 다')
check('프롬프트 — 단어마다 "단어장 뜻" 으로 싣는다 (쉼표로 여럿인 뜻도 그대로)', meaningPrompt.includes(`1. id=mm1  ${stemOf(531)} (형) — 단어장 뜻: 뜻 가, 뜻 나`) && meaningPrompt.includes(`2. id=mm2  ${stemOf(532)} (부) — 단어장 뜻: 뜻 다`))
check('프롬프트 — 풀이는 그 뜻으로 쓴다 · 더 흔한 다른 뜻으로 쓰지 마라', meaningPrompt.includes('**풀이는 단어장 뜻으로 쓴다.**') && meaningPrompt.includes('풀이는 그 뜻으로 쓴다 — 더 흔한 다른 뜻으로 쓰지 마라') && meaningPrompt.includes('적히지 않은 뜻을 끌어오지 마라'))
check('프롬프트 — 풀이 규칙의 맨 앞에 둔다 · 검수에서 걸린 낱말은 없다', meaningPrompt.indexOf('풀이는 단어장 뜻으로 쓴다') > meaningPrompt.indexOf('## 영영풀이 규칙') && meaningPrompt.indexOf('풀이는 단어장 뜻으로 쓴다') < meaningPrompt.indexOf('길이는 **10~20 단어**') && !/stubborn/i.test(meaningPrompt))
for (const { n, book } of BOOKS) {
  const payload = payloadsOf(allocate(book, { seed: n }).parts).II
  const prompt39 = buildPartIIPrompt(payload)
  check(`${n}줄 — PART II 다섯 단어의 단어장 뜻이 모두 프롬프트에 실린다`, payload.items.length === 5 && payload.items.every((it) => it.meaning && prompt39.includes(`${it.headword} (${it.pos}) — 단어장 뜻: ${it.meaning}`)))
}

/* 40. PART VI — 빈칸 번호와 정답을 본문 순서로 ------------------------ */
console.log('\n[40] PART VI — 본문 표시({31:단어})로 빈칸 번호와 정답을 본문 자리에 맞춘다')
const { alignPartVI } = await import('../src/lib/quizClient.js')
const viItems40 = ['zoral', 'zorbe', 'zorci', 'zordo', 'zoreu'].map((headword, i) => ({ id: `s${i}`, headword, pos: '명', meaning: `뜻 ${i}` }))
const viPayload40 = { items: viItems40, startNo: 31 }
const viPrompt40 = buildPartVIPrompt({ ...viPayload40, opening: 0, ending: 0 })
check('프롬프트 — 본문 표시는 번호 + 그 자리에 넣은 단어', viPrompt40.includes('`{번호:그 자리에 넣은 단어}` 꼴로 표시한다') && viPrompt40.includes('`{31:단어}` `{32:단어}`') && viPrompt40.includes('그 자리에 들어가는 단어를 반드시 함께 적는다'))
check('프롬프트 — 번호는 본문에 나오는 순서대로 (목록 순서와 상관없다)', viPrompt40.includes('빈칸 번호는 **본문에 나오는 순서대로** 31, 32, 33, 34, 35 를 쓴다') && viPrompt40.includes('목록의 순서와는 상관없다'))
check('프롬프트 — 출력 형식 · a(n) 예도 같은 꼴', viPrompt40.includes('"story": "{31:단어} 같은 표시가 든') && viPrompt40.includes('`a(n) {31:단어}`') && viPrompt40.includes('no 는 본문에서 그 단어를 넣은 자리의 번호다') && !viPrompt40.includes('`{31}`'))
// 본문에는 단어를 넷째 · 첫째 · 다섯째 · 둘째 · 셋째 순서로 넣고, blanks 의 no 는 목록 순서로 매긴 응답 (걸린 어긋남 그대로)
const STORY_ORDER = [3, 0, 4, 1, 2]
const fillerVI = 'The old baker walked slowly along the quiet river road before the morning market opened again today.'
const fakeVI = (payload, { mark = (no, word) => `{${no}:${word}}`, lead = () => 'She would' } = {}) => ({
  story: STORY_ORDER.map((from, k) => `${fillerVI} ${lead(k)} ${mark(31 + k, payload.items[from].headword, k)} it.`).join(' '),
  blanks: payload.items.map((it, i) => ({ no: 31 + i, id: it.id, answer: it.headword, clue: `단서 ${it.headword}` })),
  translation: '해석',
})
const inStory = (payload) => STORY_ORDER.map((from) => payload.items[from].headword)
const marksOf = (story) => (story.match(/\{[^}]*\}/g) || []).join('')
const answersOf = (result) => result.blanks.map((b) => `${b.no} ${b.answer}`).join(' · ')
const raw40 = fakeVI(viPayload40)
check('받은 그대로면 어긋난다 — 정답해설의 31번은 목록의 첫 단어인데 본문 31번 자리에는 넷째 단어가 있다', raw40.blanks[0].answer === 'zoral' && raw40.story.includes('{31:zordo}'))
const fixed40 = alignPartVI(fakeVI(viPayload40), viPayload40)
check('본문은 {31} 꼴로 되돌린다 — 나오는 순서대로 31 … 35', marksOf(fixed40.story) === '{31}{32}{33}{34}{35}', marksOf(fixed40.story))
check('정답은 본문 자리의 번호를 받고 번호 순으로 놓인다', answersOf(fixed40) === '31 zordo · 32 zoral · 33 zoreu · 34 zorbe · 35 zorci', answersOf(fixed40))
check('id · clue 는 정답을 따라간다', fixed40.blanks.every((b) => b.clue === `단서 ${b.answer}` && b.id === viItems40.find((it) => it.headword === b.answer).id))
check('짝이 모두 맞으면 검사에 걸리지 않는다', !('unmatched' in fixed40) && checkPart('VI', fixed40, viPayload40).length === 0, checkPart('VI', fixed40, viPayload40).join(' · '))
// 표시의 번호가 뒤섞였거나(목록 번호를 본문에 씀) 대소문자 · 공백이 달라도 나오는 순서와 단어로 맞춘다
const shuffledNo = alignPartVI(fakeVI(viPayload40, { mark: (_, word) => `{${31 + viItems40.findIndex((it) => it.headword === word)}: ${word.toUpperCase()} }` }), viPayload40)
check('표시의 번호가 뒤섞여도 나오는 순서대로 다시 매긴다 · 대소문자와 공백은 무시', marksOf(shuffledNo.story) === '{31}{32}{33}{34}{35}' && answersOf(shuffledNo) === '31 zordo · 32 zoral · 33 zoreu · 34 zorbe · 35 zorci' && !('unmatched' in shuffledNo), answersOf(shuffledNo))
check('첫 번호가 다른 재료도 그 번호부터', answersOf(alignPartVI(fakeVI(viPayload40), { ...viPayload40, startNo: 41 })).startsWith('41 zordo · 42 zoral') && marksOf(alignPartVI(fakeVI(viPayload40), { ...viPayload40, startNo: 41 }).story) === '{41}{42}{43}{44}{45}')
// 짝이 안 맞는 표시 — 둘째 자리의 단어가 정답 목록에 없는 꼴
const oneOff = alignPartVI(fakeVI(viPayload40, { mark: (no, word, k) => `{${no}:${k === 1 ? `${word}s` : word}}` }), viPayload40)
const oneOffIssues = checkPart('VI', oneOff, viPayload40)
check('짝이 안 맞는 표시가 있으면 검사가 짚는다', oneOffIssues.join() === '본문 빈칸과 정답이 맞지 않음 (32번 자리 zorals)', oneOffIssues.join(' · '))
check('짝 없는 정답은 남은 자리의 번호를 받는다 — 번호가 겹치거나 비지 않는다', answersOf(oneOff) === '31 zordo · 32 zoral · 33 zoreu · 34 zorbe · 35 zorci', answersOf(oneOff))
// 단어 없이 번호만 온 표시 — 맞춰 볼 수 없다. 모델이 매긴 번호를 그대로 두고 짚는다
const bare = fakeVI(viPayload40, { mark: (no) => `{${no}}` })
bare.blanks = STORY_ORDER.map((from, k) => ({ no: 31 + k, id: viItems40[from].id, answer: viItems40[from].headword, clue: 'c' })).reverse()
const bareFixed = alignPartVI(bare, viPayload40)
check('단어 없이 번호만 온 표시 — 모델의 번호를 그대로 두고(번호 순으로만 놓고) 맞춰 보지 못했다고 짚는다',
  answersOf(bareFixed) === '31 zordo · 32 zoral · 33 zoreu · 34 zorbe · 35 zorci' && checkPart('VI', bareFixed, viPayload40).join().startsWith('본문 빈칸과 정답이 맞지 않음 (31번 자리 · 32번 자리'), checkPart('VI', bareFixed, viPayload40).join(' · '))
check('본문 · 정답이 없는 결과도 그대로 지나간다', alignPartVI(undefined, viPayload40) === undefined && alignPartVI({ blanks: [] }, viPayload40).blanks.length === 0 && alignPartVI({ story: 'No marks here.', blanks: null }, viPayload40).story === 'No marks here.')
for (const { n, book } of BOOKS) {
  const a = allocate(book, { seed: n })
  const payload = payloadsOf(a.parts).VI
  // 첫 빈칸 앞에 관사를 둔 응답 — 표시를 되돌린 뒤에야 a(n) 으로 바뀐다
  const flow40 = await withFetch([fakeVI(payload, { lead: (k) => (k === 0 ? 'She kept a' : 'She would') })], () => generateQuizParts({ parts: a.parts, model: 'm', effort: 'e', only: ['VI'] }))
  const made40 = flow40.out.byPart.VI
  check(`${n}줄 — 생성: 호출 한 번 그대로 · 본문은 {31} 꼴 · 빈칸 앞 관사는 a(n)`, flow40.sent.length === 1 && flow40.sent[0].part === 'VI' && marksOf(made40.result.story) === '{31}{32}{33}{34}{35}' && made40.result.story.includes('She kept a(n) {31} it.'), made40.result.story.slice(95, 160))
  check(`${n}줄 — 생성: 정답이 본문 순서로 저장되고 검사에 걸리지 않는다`, made40.result.blanks.map((b) => b.answer).join() === inStory(payload).join() && made40.result.blanks.map((b) => b.no).join() === '31,32,33,34,35' && made40.issues.length === 0, `${answersOf(made40.result)} | ${made40.issues.join(' · ')}`)
  check(`${n}줄 — 보기 다섯은 그대로 정답 다섯이다`, [...flow40.out.choices.VI].sort().join() === [...inStory(payload)].sort().join())
  const doc40 = await answerDocText({ gen: flow40.out })
  check(`${n}줄 — 정답해설의 번호가 본문 자리와 같다`, doc40.includes(inStory(payload).map((word, k) => `${31 + k} ${word}`).join(' ')), doc40.slice(doc40.indexOf('31 '), doc40.indexOf('31 ') + 90))
}

console.log(`\n${failures === 0 ? '전체 통과' : `${failures}건 실패`}\n`)
process.exit(failures ? 1 : 0)
