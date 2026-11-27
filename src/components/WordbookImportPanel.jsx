import { useEffect, useMemo, useRef } from 'react'
import { useStore } from '../store.js'
import { compareWork, linkRowsToPassages } from '../lib/importXlsx.js'
import ImportNotes from './ImportNotes.jsx'
import WorkCompare from './WorkCompare.jsx'

/**
 * 불러온 단어장 확인 패널 — 무엇이 들어왔는지 보이고, 버튼을 누르면 ④ 시험지로 간다.
 *
 * 단어장을 불러오는 자리가 둘이라(① 지문 입력 화면 · ③ 단어장이 아직 없을 때의 화면) 두 곳이 함께 쓴다.
 * 예전에는 ① 화면 안에만 있었고 입구가 흐린 글 한 줄이었다. 지문을 넣은 사람은 헤더의 ③ 을 눌러 보는데
 * 그 칩은 막혀 있어, 만들어 둔 단어장으로 시험지를 내는 길을 찾지 못했다.
 *
 * 파일을 고르자마자 넘기지 않고 한 번 멈춘다 — 무엇이 들어왔는지, 지금 작업의 무엇이 밀려나는지 본 뒤에 넘긴다.
 * 패널은 지금 지문과 매번 다시 견주므로, 띄운 채 지문을 올려도 된다.
 *
 * @param {{name, rows, passages, docTitle, warnings}} imported 읽어 들인 단어장 (readWordbook 결과 + 파일 이름)
 * @param {() => void} onCancel
 * @param {string} passageHint 지문도 파일 속 지문도 없을 때, 앞뒤 문장을 붙이려면 어떻게 하는지 — 화면마다 길이 다르다
 */
export default function WordbookImportPanel({ imported, onCancel, passageHint }) {
  const { rows, selections, passages, docTitle, loadWordbook } = useStore()

  // 불러올 단어장을 지금 작업과 견준다. 무엇이 바뀌는지 보여주고, 다른 작업이면 붉게 세운다.
  const comparison = useMemo(
    () => compareWork({ rows, selections, passages, docTitle }, imported),
    [imported, rows, selections, passages, docTitle]
  )
  const otherWork = Boolean(comparison.hasWork && !comparison.sameWork)

  /**
   * 지문이 들어 있지 않은 단어장(검수를 거치며 숨김 시트가 빠진 파일)인데, 같은 지문을 이미 넣어 두었으면
   * 넣어 둔 지문을 그대로 쓰고 줄만 그 지문에 잇는다. 표제어 선택 · 단어장 생성을 거치지 않고도
   * PART IV 에 앞뒤 문장을 붙일 수 있는 시험지가 된다.
   */
  const link = useMemo(
    () =>
      !imported.passages.length && passages.length > 0 && comparison.sameWork
        ? linkRowsToPassages(imported.rows, passages)
        : null,
    [imported, passages, comparison]
  )
  // 지문은 남고 밀려나는 것이 없으면(고른 표제어도 표도 없음) 견줌 알림을 띄울 일이 없다
  const nothingLost = Boolean(link) && !rows.length && !selections.length

  /**
   * 표제어 선택 · 단어장 생성을 거치지 않는 경로다. 파일에 지문이 들어 있으면 지금 작업이 전부 밀리고,
   * 넣어 둔 지문에 이으면(link) 고른 표제어와 표만 밀린다.
   * 예전의 "모두 지우고 바꿀까요?" 확인 창은 뺐다 — 늘 같은 문구라 습관처럼 넘기게 된다.
   * 대신 지금 작업과 견준 내용을 보이고, 바꾼 작업은 store 가 한 벌 보관해 되살릴 수 있다.
   */
  const apply = () => {
    if (link) loadWordbook({ rows: link.rows, docTitle: imported.docTitle, keepPassages: true })
    else loadWordbook({ rows: imported.rows, passages: imported.passages, docTitle: imported.docTitle })
  }

  // 화면 아래(붙어 있는 시작 막대)에서 파일을 골랐으면 패널이 화면 밖에 뜬다 — 뜨는 자리로 데려간다
  const ref = useRef(null)
  useEffect(() => {
    ref.current?.scrollIntoView?.({ behavior: 'smooth', block: 'nearest' })
  }, [imported])

  return (
    <div className="panel" ref={ref}>
      <div className="panel-title">
        불러온 단어장
        <span className="count-pill">표제어 {imported.rows.length}개</span>
      </div>
      <div className="import-body">
        <p className="hint">
          {imported.name}
          {imported.docTitle && ` · 제목 “${imported.docTitle}”`}
          {imported.passages.length
            ? ` · 지문 ${imported.passages.length}개도 함께 들어 있습니다`
            : ' · 지문은 들어 있지 않습니다'}
        </p>

        {link ? (
          <div className="notice-box">
            지금 넣어 둔 <strong>지문 {passages.length}개를 그대로 씁니다.</strong> 표제어 선택 · 단어장 생성은
            건너뜁니다. 출처 문장으로 {imported.rows.length}줄 가운데 <strong>{link.linked}줄</strong>을 지문에
            이었습니다 — PART IV 에 앞뒤 문장을 붙일 수 있습니다.
            {link.unlinked.length > 0 && (
              <>
                {' '}
                지문에서 출처 문장을 찾지 못한 {link.unlinked.length}줄은 출처 문장 하나만 씁니다.
                <div className="import-failed">{link.unlinked.join(' · ')}</div>
              </>
            )}
          </div>
        ) : (
          !imported.passages.length && (
            <p className="hint">
              지문이 없어 PART IV 는 <strong>출처 문장 하나만</strong> 씁니다. 앞뒤 문장을 붙이지는 못하지만
              시험지는 그대로 만들어집니다.
              {!passages.length && passageHint && ` ${passageHint}`}
            </p>
          )
        )}

        <ImportNotes warnings={imported.warnings} />

        {!nothingLost && <WorkCompare cmp={comparison} />}

        <div className="import-actions">
          {otherWork ? (
            <button className="btn danger" onClick={apply}>
              다른 작업으로 바꾸기
            </button>
          ) : (
            <button className="btn primary" onClick={apply}>
              {link ? '이 지문과 단어장으로 시험지 만들기 →' : '이 단어장으로 시험지 만들기 →'}
            </button>
          )}
          <button className={otherWork ? 'btn' : 'btn ghost'} onClick={onCancel}>
            취소
          </button>
        </div>
      </div>
    </div>
  )
}
