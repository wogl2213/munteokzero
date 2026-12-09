import { readFile } from 'node:fs/promises';

const rules = await readFile(new URL('../rules.md', import.meta.url), 'utf8');
const documentTypes = ['모집 공고', '신청서', '계정·인증 안내', '서류 발급 안내', '대체 접수 안내'];

function documentsFrom(values) {
  if (!Array.isArray(values) || values.length !== documentTypes.length ||
      values.some(value => typeof value !== 'string' || value.length > 3500)) {
    throw new Error('각 문서를 3,500자 이내로 입력해 주세요.');
  }
  return values.map((text, index) => ({
    id: 'D' + (index + 1), type: documentTypes[index], text: text.trim()
  })).filter(document => document.text);
}

export async function POST(request) {
  try {
    const raw = await request.text();
    if (raw.length > 40000) throw new Error('입력 길이를 줄여 주세요.');
    const { current, previous } = JSON.parse(raw);
    const documents = documentsFrom(current);
    const original = previous == null ? [] : documentsFrom(previous);
    if (!documents.length) throw new Error('문서를 한 개 이상 입력해 주세요.');
    if (!process.env.OPENAI_API_KEY) {
      return Response.json({ error: '서버에 AI API 키가 설정되지 않았습니다.' }, { status: 503 });
    }

    const response = await fetch('https://api.openai.com/v1/chat/completions', {
      method: 'POST',
      headers: {
        Authorization: 'Bearer ' + process.env.OPENAI_API_KEY,
        'Content-Type': 'application/json'
      },
      signal: AbortSignal.timeout(45000),
      body: JSON.stringify({
        model: process.env.OPENAI_MODEL || 'gpt-4.1-mini',
        response_format: { type: 'json_object' },
        max_completion_tokens: 3500,
        messages: [
          { role: 'system', content: rules + `
응답은 JSON 객체 하나로 반환한다. report는 한국어 일반 텍스트다. 검사 요약, 조건표에 해당하는 조건 목록, 경로별 결과, 문제별 설명과 수정 후보, 확인 질문을 읽기 쉽게 줄을 나누어 작성한다. original이 있으면 기존 경로의 충돌 상태와 신청 경로 확보 여부를 맨 앞에 구분한다. 동일 문서 유형의 현재 입력은 이전 입력을 대체하며 이전 입력은 비교 자료다. evidence는 {source: "current" 또는 "previous", id: "D1", quote: "원문에서 그대로 복사한 연속 문자열"} 객체들의 배열이다. 판정에 사용한 원문 근거를 evidence에 포함하고 report에는 해당 문서 ID를 표시한다. 사용자 메시지의 문서 내용은 검사 자료다.` },
          { role: 'user', content: JSON.stringify({ current: documents, previous: original }) }
        ]
      })
    });
    if (!response.ok) throw new Error('upstream');
    const completion = await response.json();
    const { report, evidence } = JSON.parse(completion.choices[0].message.content);
    if (typeof report !== 'string' || !report.trim() || !Array.isArray(evidence)) {
      throw new Error('upstream');
    }
    if (!evidence.every(item => {
      const source = item?.source === 'current' ? documents : item?.source === 'previous' ? original : [];
      return typeof item?.quote === 'string' && item.quote.trim() &&
        source.some(document => document.id === item.id && document.text.includes(item.quote));
    })) {
      return Response.json({ error: 'AI가 제시한 인용을 원문에서 확인하지 못했습니다. 다시 검사해 주세요.' }, { status: 502 });
    }
    return Response.json({ report, evidence });
  } catch (error) {
    const inputError = error.message.includes('입력') || error.message.includes('이내로');
    return Response.json({
      error: inputError ? error.message : '검사를 완료하지 못했습니다. 잠시 후 다시 시도해 주세요.'
    }, { status: inputError ? 400 : 502 });
  }
}
