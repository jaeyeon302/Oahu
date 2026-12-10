// Messages of the file readers (lnb.js, trc.js) in the page's language. The readers write English
// sentences (tests and JavaScriptCore read those) and give each warning and thrown Error an issue
// {code, vars}: warnings[i] has issues[i], an Error has e.issue. The UI shows the text of the code
// here, and the English sentence for a code it does not know. DOM-free.

export const I18N = {
  en: {
    'parser.lnb.legacyZip': 'This is a legacy ZIP LabNotebook; legacy ZIP notebooks are not supported yet.',
    'parser.lnb.notLnb': 'Not a LabNotebook (.lnb) file.',
    'parser.lnb.directoryRange': 'The notebook is damaged or truncated: its file directory ({length} bytes at byte {offset}) does not end at the end of the file ({size} bytes).',
    'parser.lnb.noDirectory': 'The notebook is damaged: no file directory was found.',
    'parser.lnb.version': 'Unknown LabNotebook container version {version}.',
    'parser.lnb.headerChecksum': 'The notebook header checksum does not match (stored {stored}, computed {computed}); the file may be damaged.',
    'parser.lnb.dataLength': 'The header’s data length ({length} bytes) does not reach the file directory at byte {offset}.',
    'parser.lnb.dirChecksum': 'The file directory checksum does not match (stored {stored}, computed {computed}); the file may be damaged.',
    'parser.lnb.skippedEntry': 'Entry {position} of the file directory was skipped: its name, offset or size is missing.',
    'parser.lnb.pastEnd': '{name} extends past the end of the notebook’s data area.',
    'parser.trc.noMarker': 'Not a LeCroy waveform: "WAVEDESC" was not found in its first {limit} bytes.',
    'parser.trc.truncatedDescriptor': 'The file is truncated: the waveform descriptor needs {need} bytes at byte {offset}, but only {have} are there.',
    'parser.trc.commOrder': 'Unsupported byte order (COMM_ORDER {value}).',
    'parser.trc.commType': 'Unsupported sample format (COMM_TYPE {value}).',
    'parser.trc.negativeLength': 'The header gives a negative length for {field} ({value}).',
    'parser.trc.shortDescriptor': 'WAVE_DESCRIPTOR is {value} bytes, shorter than the {min} bytes a descriptor needs.',
    'parser.trc.truncated': 'The file is truncated: the header declares {need} bytes from byte {offset}, but only {have} are there.',
    'parser.trc.negativeCount': 'The number of points is negative (WAVE_ARRAY_COUNT {value}).',
    'parser.trc.badInterval': 'The sample interval is not a positive number (HORIZ_INTERVAL {value}).',
    'parser.trc.badGain': 'The vertical gain is zero or not a number (VERTICAL_GAIN {value}).',
    'parser.trc.shortData': 'The samples are incomplete: {count} points need {need} bytes, but WAVE_ARRAY_1 holds {have}.',
    'parser.trc.unknownTemplate': 'Unknown descriptor template "{template}"; read with the LECROY_2_3 layout.',
    'parser.trc.extraData': 'WAVE_ARRAY_1 holds {bytes} bytes more than the points need; they are ignored.',
    'parser.trc.ris': 'This trace has RIS times (RIS_TIME_ARRAY, {bytes} bytes); RIS interleaving is not applied to the time axis.',
    'parser.trc.array2': 'A second data array (WAVE_ARRAY_2, {bytes} bytes; e.g. an FFT’s imaginary part, an extrema floor or peak-detect pairs) is ignored.',
    'parser.trc.trailing': '{bytes} bytes after the waveform were not read (a template 2_4 trace over 2 GB continues there).',
    'parser.trc.segmentCount': 'SUBARRAY_COUNT {segments} does not divide WAVE_ARRAY_COUNT {count}; read as one segment.',
    'parser.trc.trigLength': 'The trigger time block (TRIGTIME_ARRAY, {bytes} bytes) is not a multiple of {entry} bytes.',
    'parser.trc.trigMissing': 'The trigger time block has {entries} entries for {segments} segments; the other segments start at HORIZ_OFFSET.',
    'parser.trc.trigBad': 'Segment {segments} has no valid trigger offset (TRIGTIME_ARRAY); it starts at HORIZ_OFFSET.',
    'parser.trc.trigCount': 'The trigger time block has {entries} segments, but SUBARRAY_COUNT says {segments}.',
    'parser.trc.badStart': 'The record’s start time is not a number (HORIZ_OFFSET {value}); the trace may not be drawn.',
    'parser.trc.badOffset': 'The vertical offset is not a number (VERTICAL_OFFSET {value}); the trace’s values cannot be computed.',
    'parser.png.damaged': 'The image data is damaged or is not a PNG image.',
  },
  ko: {
    'parser.lnb.legacyZip': '예전 ZIP 형식의 LabNotebook입니다. 이 형식은 아직 열 수 없습니다.',
    'parser.lnb.notLnb': 'LabNotebook(.lnb) 파일이 아닙니다.',
    'parser.lnb.directoryRange': '노트북이 손상되었거나 잘렸습니다. 파일 목록(바이트 {offset}부터 {length}바이트)이 파일 끝({size}바이트)에서 끝나지 않습니다.',
    'parser.lnb.noDirectory': '노트북이 손상되었습니다. 파일 목록을 찾지 못했습니다.',
    'parser.lnb.version': '알 수 없는 LabNotebook 컨테이너 버전입니다(버전 {version}).',
    'parser.lnb.headerChecksum': '노트북 헤더의 체크섬이 맞지 않습니다(저장값 {stored}, 계산값 {computed}). 파일이 손상되었을 수 있습니다.',
    'parser.lnb.dataLength': '헤더의 데이터 길이({length}바이트)가 바이트 {offset}에 있는 파일 목록까지 닿지 않습니다.',
    'parser.lnb.dirChecksum': '파일 목록의 체크섬이 맞지 않습니다(저장값 {stored}, 계산값 {computed}). 파일이 손상되었을 수 있습니다.',
    'parser.lnb.skippedEntry': '파일 목록의 항목 {position}에 이름, 위치 또는 크기가 없어 건너뛰었습니다.',
    'parser.lnb.pastEnd': '{name} 파일이 노트북의 데이터 영역 끝을 넘어갑니다.',
    'parser.trc.noMarker': 'LeCroy 파형이 아닙니다. 처음 {limit}바이트 안에 "WAVEDESC"가 없습니다.',
    'parser.trc.truncatedDescriptor': '파일이 잘렸습니다. 파형 설명(WAVEDESC)에는 바이트 {offset}부터 {need}바이트가 필요한데 {have}바이트만 있습니다.',
    'parser.trc.commOrder': '지원하지 않는 바이트 순서입니다(COMM_ORDER {value}).',
    'parser.trc.commType': '지원하지 않는 샘플 형식입니다(COMM_TYPE {value}).',
    'parser.trc.negativeLength': '헤더에 적힌 {field} 길이가 음수입니다({value}).',
    'parser.trc.shortDescriptor': 'WAVE_DESCRIPTOR 길이({value}바이트)가 파형 설명에 필요한 {min}바이트보다 짧습니다.',
    'parser.trc.truncated': '파일이 잘렸습니다. 헤더에는 바이트 {offset}부터 {need}바이트가 있다고 되어 있지만 {have}바이트만 있습니다.',
    'parser.trc.negativeCount': '점 개수가 음수입니다(WAVE_ARRAY_COUNT {value}).',
    'parser.trc.badInterval': '샘플 간격이 양수가 아닙니다(HORIZ_INTERVAL {value}).',
    'parser.trc.badGain': '수직 이득이 0이거나 숫자가 아닙니다(VERTICAL_GAIN {value}).',
    'parser.trc.shortData': '샘플이 모자랍니다. 점 {count}개에는 {need}바이트가 필요한데 WAVE_ARRAY_1에는 {have}바이트만 있습니다.',
    'parser.trc.unknownTemplate': '알 수 없는 파형 설명 템플릿("{template}")이라 LECROY_2_3 형식으로 읽었습니다.',
    'parser.trc.extraData': 'WAVE_ARRAY_1에 점 개수보다 {bytes}바이트가 더 있어 무시했습니다.',
    'parser.trc.ris': '이 트레이스에는 RIS 시각(RIS_TIME_ARRAY, {bytes}바이트)이 있지만 시간축에 RIS 인터리빙을 적용하지 않았습니다.',
    'parser.trc.array2': '두 번째 데이터 배열(WAVE_ARRAY_2, {bytes}바이트. 예: FFT의 허수부, 극값의 하한, 피크 검출 쌍)은 무시했습니다.',
    'parser.trc.trailing': '파형 뒤의 {bytes}바이트는 읽지 않았습니다(2 GB가 넘는 템플릿 2_4 트레이스는 그 뒤에 이어집니다).',
    'parser.trc.segmentCount': '점 개수(WAVE_ARRAY_COUNT {count})가 세그먼트 수(SUBARRAY_COUNT {segments})로 나누어떨어지지 않아 세그먼트 하나로 읽었습니다.',
    'parser.trc.trigLength': '트리거 시각 블록(TRIGTIME_ARRAY, {bytes}바이트)의 길이가 {entry}바이트의 배수가 아닙니다.',
    'parser.trc.trigMissing': '세그먼트 {segments}개에 트리거 시각이 {entries}개뿐이어서 나머지 세그먼트는 HORIZ_OFFSET부터 시작합니다.',
    'parser.trc.trigBad': '세그먼트 {segments}의 트리거 오프셋(TRIGTIME_ARRAY)이 잘못되어 HORIZ_OFFSET부터 시작합니다.',
    'parser.trc.trigCount': '트리거 시각 블록에는 세그먼트가 {entries}개 있지만 SUBARRAY_COUNT는 {segments}입니다.',
    'parser.trc.badStart': '기록 시작 시각(HORIZ_OFFSET {value})이 숫자가 아니어서 트레이스가 그려지지 않을 수 있습니다.',
    'parser.trc.badOffset': '수직 오프셋(VERTICAL_OFFSET {value})이 숫자가 아니어서 트레이스의 값을 계산할 수 없습니다.',
    'parser.png.damaged': '이미지 데이터가 손상되었거나 PNG 이미지가 아닙니다.',
  },
};

/**
 * A reader's message in the page's language: the text of `issue.code` translated with `t` (vars
 * filled in), or `fallback` (the reader's English sentence) when there is no issue or its code is
 * not known here.
 * @param {{code:string, vars?:Object}|null|undefined} issue
 * @param {string} fallback
 * @param {(key:string, vars?:Object) => string} t
 */
export function parserMessage(issue, fallback, t) {
  const code = typeof issue?.code === 'string' ? issue.code : null;
  return code && Object.hasOwn(I18N.en, `parser.${code}`) ? t(`parser.${code}`, issue.vars ?? {}) : fallback;
}

/**
 * `vars` of a message that quotes a reader's error or warning (as {detail}, {text} or {message}),
 * with that text translated (parserMessage); `vars` itself when there is no issue.
 * @param {Object} vars
 * @param {{code:string, vars?:Object}|null|undefined} issue
 * @param {(key:string, vars?:Object) => string} t
 */
export function issueVars(vars, issue, t) {
  if (!issue) return vars;
  const out = { ...vars };
  for (const k of ['detail', 'text', 'message']) {
    if (typeof out[k] === 'string') out[k] = parserMessage(issue, out[k], t);
  }
  return out;
}

/** Issue codes of a trace header that mean its points cannot be placed or computed (trc.js). */
const UNDRAWABLE = ['trc.badStart', 'trc.badOffset'];

/**
 * The first warning of a trace header (trc.js parseTrcHeader, or main.js summarize: warnings and
 * issues) that means the trace cannot be drawn: no finite start time (trc.badStart) or vertical
 * offset (trc.badOffset). Returns {text, issue}, or null.
 * @param {{warnings?:string[], issues?:{code:string, vars?:Object}[]}|null|undefined} info
 */
export function undrawableWarning(info) {
  const issues = Array.isArray(info?.issues) ? info.issues : [];
  const i = issues.findIndex((issue) => UNDRAWABLE.includes(issue?.code));
  return i < 0 ? null : { text: info.warnings?.[i] ?? '', issue: issues[i] };
}
