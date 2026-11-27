import { useRef, useState } from 'react'
import { useStore } from '../store.js'
import { readWordbook } from '../lib/importXlsx.js'
import { fetchGoogleFile } from '../lib/textExtract.js'
import WordbookImportPanel from './WordbookImportPanel.jsx'

/**
 * ③ 단어장 화면 — 단어장이 아직 없을 때.
 *
 * 예전에는 표가 없으면 헤더의 ③ 칩이 막혀 있었다. 지문을 넣고 "이미 완성한 단어장을 넣으려는" 사람은
 * 단어장이 ③ 의 일이라 ③ 을 누르는데, 막힌 칩은 왜 막혔는지도 다른 길이 어디인지도 말해 주지 않는다.
 * 단어장이 생기는 길은 둘이다 — 만들어 둔 파일을 불러오거나, 지문에서 표제어를 골라 새로 만들거나.
 * 그 갈림을 ③ 에서 그대로 보여준다. 막힌 칩 대신 갈 수 있는 화면이 다음 할 일을 알려 준다.
 *
 * 왼쪽(불러오기)이 주 버튼이다 — 표 없이 ③ 에 온 사람은 대개 불러오려는 사람이고,
 * 새로 만드는 사람은 ② 의 "단어장 생성" 버튼으로 이 화면을 거치지 않고 표에 닿는다.
 */
export default function WordbookStart() {
  const { passages, selections, setStep } = useStore()
  // 읽어 들인 단어장. 바로 넘기지 않고 확인 패널에서 한 번 멈춘다
  const [imported, setImported] = useState(null)
  const [reading, setReading] = useState(false)
  const [error, setError] = useState('')
  const [over, setOver] = useState(false)
  const [linkDraft, setLinkDraft] = useState(null) // 구글 드라이브 링크 입력창 내용. null 이면 닫힌 상태
  const fileRef = useRef(null)

  const read = async (file) => {
    if (!file) return
    setError('')
    setImported(null)
    if (!/\.xlsx$/i.test(file.name)) {
      setError('단어장은 이 앱에서 내려받은 엑셀(.xlsx) 파일이어야 합니다.')
      return
    }
    setReading(true)
    try {
      setImported({ name: file.name, ...(await readWordbook(file)) })
    } catch (err) {
      setError(err.message)
    } finally {
      setReading(false)
    }
  }

  /**
   * 구글 드라이브 링크의 단어장을 받아, 직접 고른 파일과 같은 길(read)로 넘긴다. ① 의 지문 링크와 같은 서버 길이다.
   * 받지 못하면 입력창을 열어 둔다 — 링크나 공유 설정을 고쳐 다시 누른다.
   */
  const readLink = async () => {
    setError('')
    setImported(null)
    let file
    try {
      setReading(true)
      file = await fetchGoogleFile(linkDraft.trim())
    } catch (err) {
      setError(err.message)
      return
    } finally {
      setReading(false)
    }
    setLinkDraft(null)
    read(file)
  }

  return (
    <div className="setup">
      <div className="setup-inner">
        <div className="start-head">
          <h2>단어장이 아직 없습니다</h2>
          <p>단어장은 두 가지 길로 만들어집니다. 이미 완성한 단어장이 있으면 불러오고, 없으면 지문에서 새로 만드세요.</p>
        </div>

        <div className="start-grid">
          {/* 길 하나 — 만들어 둔 단어장. 파일을 끌어다 놓아도 된다 */}
          <section
            className={`start-card pick${over ? ' over' : ''}`}
            onDragOver={(e) => {
              e.preventDefault()
              setOver(true)
            }}
            onDragLeave={() => setOver(false)}
            onDrop={(e) => {
              e.preventDefault()
              setOver(false)
              read(e.dataTransfer.files?.[0])
            }}
          >
            <span className="start-tag">완성한 단어장이 있을 때</span>
            <h3>단어장 불러오기</h3>
            <p>
              엑셀(.xlsx) 단어장을 불러오면 표제어 선택 · 단어장 생성을 건너뛰고 <strong>바로 시험지를 만듭니다.</strong>{' '}
              검수를 마친 파일도 됩니다.
            </p>
            <p className="start-note">
              {passages.length
                ? `넣어 둔 지문 ${passages.length}개를 그대로 씁니다 — PART IV 에 앞뒤 문장을 붙일 수 있습니다.`
                : '지문 없이도 시험지는 만들어집니다. PART IV 에 앞뒤 문장을 붙이려면 ① 에서 지문을 먼저 넣어 두세요.'}
            </p>
            <input
              ref={fileRef}
              type="file"
              accept=".xlsx"
              hidden
              onChange={(e) => {
                read(e.target.files?.[0])
                e.target.value = ''
              }}
            />
            <div className="start-actions">
              <button className="btn primary" disabled={reading} onClick={() => fileRef.current?.click()}>
                {reading ? <span className="spinner" /> : null}
                {reading ? '읽는 중…' : '단어장 파일 고르기'}
              </button>
              {/* 드라이브에 둔 단어장은 내려받지 않고 링크로 받는다 */}
              <button className="btn" disabled={reading} onClick={() => setLinkDraft('')}>
                구글 드라이브 링크로 불러오기
              </button>
            </div>
          </section>

          {/* 길 둘 — 지문에서 새로 만들기 */}
          <section className="start-card">
            <span className="start-tag">단어장이 없을 때</span>
            <h3>지문에서 새로 만들기</h3>
            {passages.length ? (
              <>
                <p>
                  ② 에서 표제어를 고른 뒤 <strong>단어장 생성</strong>을 누르면, AI 가 뜻 · 파생어 · 유의어 · 반의어를 채워
                  이 화면에 표를 만듭니다.
                </p>
                <p className="start-note">
                  지문 {passages.length}개
                  {selections.length ? ` · 고른 표제어 ${selections.length}개` : ' · 아직 고른 표제어가 없습니다'}
                </p>
                <button className="btn" onClick={() => setStep('select')}>
                  ② 표제어 선택으로 →
                </button>
              </>
            ) : (
              <>
                <p>
                  ① 에서 지문을 넣고 ② 에서 표제어를 고르면, AI 가 뜻 · 파생어 · 유의어 · 반의어를 채워 이 화면에 표를
                  만듭니다.
                </p>
                <p className="start-note">아직 넣은 지문이 없습니다</p>
                <button className="btn" onClick={() => setStep('input')}>
                  ① 지문 입력으로 →
                </button>
              </>
            )}
          </section>
        </div>

        {/* 구글 드라이브 링크 입력 — ① 의 "구글 링크로 불러오기" 와 같은 모양 */}
        {linkDraft !== null && (
          <div className="panel link-panel">
            <div className="panel-title">구글 드라이브 링크로 불러오기</div>
            <div style={{ padding: 12, display: 'flex', flexDirection: 'column', gap: 10 }}>
              <p className="hint" style={{ margin: 0 }}>
                구글 드라이브에 올린 단어장(.xlsx)의 링크를 붙여넣으세요. 구글 시트로 바꿔 둔 단어장은 엑셀로 내보내
                받습니다. 공유 설정이 <strong>링크가 있는 모든 사용자</strong>여야 읽을 수 있습니다.
              </p>
              <input
                type="url"
                autoFocus
                value={linkDraft}
                onChange={(e) => setLinkDraft(e.target.value)}
                onKeyDown={(e) => e.key === 'Enter' && linkDraft.trim() && !reading && readLink()}
                placeholder="https://docs.google.com/spreadsheets/d/…"
                spellCheck={false}
              />
              <div style={{ display: 'flex', gap: 8 }}>
                <button className="btn primary" disabled={!linkDraft.trim() || reading} onClick={readLink}>
                  {reading ? '받는 중…' : '이 링크의 단어장 불러오기'}
                </button>
                <button className="btn ghost" onClick={() => setLinkDraft(null)}>
                  취소
                </button>
              </div>
            </div>
          </div>
        )}

        {error && <div className="error-box">{error}</div>}

        {imported && (
          <WordbookImportPanel
            imported={imported}
            onCancel={() => setImported(null)}
            passageHint="앞뒤 문장을 붙이려면 ① 에서 지문을 먼저 넣은 뒤 이 화면에서 다시 불러오세요."
          />
        )}
      </div>
    </div>
  )
}
