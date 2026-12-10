// UI strings in English (default) and Korean.
// Static text in index.html carries data-i18n="key" (text) or data-i18n-title="key" (tooltip);
// dynamic text is built with t(key, vars). Variables are written {name}.

const STORAGE_KEY = 'oahu.lang';

export const dictionaries = {
  en: {
    'action.open': 'Open',
    'action.openTitle': 'Open a LabNotebook (.lnb) or one or more waveform files (.trc). Shortcut: Ctrl+O (⌘O on a Mac)',
    'lang.label': 'Language',

    'empty.title': 'Drop a LabNotebook file here',
    'empty.body': 'Or choose Open (Ctrl+O, or ⌘O on a Mac). Oahu opens LabNotebook notebooks (.lnb) and waveform files (.trc); several .trc files open together.',
    'empty.choose': 'Choose a file',
    'empty.privacy': 'Files are read in this browser and never uploaded.',
    'drop.hint': 'Drop to open',

    'status.opening': 'Opening {name}…',
    'status.readingHeaders': 'Reading trace headers: {done} of {total}',
    'status.readingScreen': 'Reading the screen image…',

    'nb.file': 'File',
    'nb.reportTime': 'Report time',
    'nb.instrument': 'Instrument',
    'nb.firmware': 'Firmware',
    'nb.gridMode': 'Grid mode',
    'nb.traces': 'Traces',
    'nb.singleTrace': 'Single waveform file (.trc)',
    'nb.traceFiles': '{count} waveform files (.trc)',
    'note.raw': '{text}',
    'note.setupFailed': 'Setup.lss could not be read: {detail}',
    'note.recordFailed': 'XPortRecord.xml could not be read: {detail}',

    'tab.scope': 'Scope',
    'tab.traces': 'Traces',
    'tab.screen': 'Original screen',
    'scope.hint': 'Wheel: zoom time · Drag: pan · Double-click: reset · Shift+wheel: scale of the selected trace',
    'scope.export': 'Export PNG',
    'scope.layout': 'Layout',
    'scope.layoutOriginal': 'Original ({mode})',
    'nb.footerFirmware': 'FW {version}',
    'nb.footerTraces': '{count} traces',
    'scope.error': 'The waveforms could not be drawn: {detail}',
    'scope.loadError': 'Trace {name} could not be read: {message}',
    'traces.hint': 'Expand a row to see every field of its WAVEDESC header.',

    'col.trace': 'Trace',
    'col.label': 'Label',
    'col.points': 'Points',
    'col.segments': 'Segments',
    'col.dt': 'dt',
    'col.dtTitle': 'Sample interval (HORIZ_INTERVAL)',
    'col.t0': 't0',
    'col.t0Title': 'Time of the first point relative to the trigger (HORIZ_OFFSET)',
    'col.unit': 'Unit',
    'col.unitTitle': 'Vertical unit (VERTUNIT)',
    'col.gain': 'Gain',
    'col.gainTitle': 'VERTICAL_GAIN. Value = gain × raw − offset',
    'col.offset': 'Offset',
    'col.offsetTitle': 'VERTICAL_OFFSET. Value = gain × raw − offset',
    'col.view': 'View',
    'col.viewTitle': 'Shown on the oscilloscope screen (View in Setup.lss)',
    'col.grid': 'Grid',
    'col.gridTitle': 'Grid the trace was drawn on (UseGrid in Setup.lss)',
    'col.warnings': 'Warnings',

    'row.expand': 'Show details',
    'row.collapse': 'Hide details',
    'cell.reading': 'Reading…',
    'cell.on': 'On',
    'cell.off': 'Off',
    'cell.notOnGrid': 'Off grid',

    'detail.size': 'Size',
    'detail.position': 'Position in file (byte)',
    'detail.fileTime': 'File time',
    'detail.verScale': 'Vertical scale per division (Setup.lss)',
    'detail.verOffset': 'Vertical offset (Setup.lss)',
    'detail.wavedesc': 'WAVEDESC header ({template})',

    'screen.none': 'This file has no screen image.',
    'screen.alt': 'Oscilloscope screen captured when the notebook was saved',
    'screen.caption': '{name}, {width} × {height} px',

    'banner.dismiss': 'Close',
    'gpu.title': 'GPU acceleration (WebGL 2) is required.',
    'gpu.body': 'WebGL 2 is not available in this browser, so waveforms cannot be drawn. Check that hardware acceleration is turned on in the browser settings, or use one of the browsers below.',
    'gpu.browsers': 'Supported desktop browsers (a current version is recommended):',
    'gpu.minVersion': '{browser} {version}+',

    'error.empty': 'The file is empty: {name}',
    'error.notLnb': 'Not a LabNotebook file: {name}. Oahu opens .lnb notebooks and .trc waveform files.',
    'error.zip': '{name} is a ZIP archive. Legacy ZIP notebooks are not supported yet; if the archive holds .lnb files, extract them and open those.',
    'error.truncated': '{name} is truncated: the file ends before its contents do. The copy may have been interrupted; copy it again from the original.',
    'error.readFailed': 'Could not open {name}: {detail}',
    'error.oneFile': 'Only one notebook can be open at a time; opened {name}. Several files open together only when all of them are .trc files.',
    'error.trace': 'Could not read this trace: {detail}',
    'error.screen': 'Could not read the screen image: {detail}',
  },

  ko: {
    'action.open': '열기',
    'action.openTitle': 'LabNotebook(.lnb) 또는 파형 파일(.trc, 여러 개 가능) 열기. 단축키: Ctrl+O (Mac은 ⌘O)',
    'lang.label': '언어',

    'empty.title': 'LabNotebook 파일을 여기에 끌어다 놓으세요',
    'empty.body': '또는 열기를 누르세요(Ctrl+O, Mac은 ⌘O). LabNotebook 노트북(.lnb)과 파형 파일(.trc)을 열 수 있으며, .trc 파일은 여러 개를 한꺼번에 열 수 있습니다.',
    'empty.choose': '파일 선택',
    'empty.privacy': '파일은 이 브라우저 안에서만 읽으며 어디에도 업로드하지 않습니다.',
    'drop.hint': '놓으면 파일을 엽니다',

    'status.opening': '{name} 여는 중…',
    'status.readingHeaders': '트레이스 헤더 읽는 중: {total}개 중 {done}개',
    'status.readingScreen': '화면 이미지 읽는 중…',

    'nb.file': '파일',
    'nb.reportTime': '저장 시각',
    'nb.instrument': '장비',
    'nb.firmware': '펌웨어',
    'nb.gridMode': '화면 분할',
    'nb.traces': '트레이스 수',
    'nb.singleTrace': '단일 파형 파일(.trc)',
    'nb.traceFiles': '파형 파일(.trc) {count}개',
    'note.raw': '{text}',
    'note.setupFailed': 'Setup.lss 파일을 읽지 못했습니다: {detail}',
    'note.recordFailed': 'XPortRecord.xml 파일을 읽지 못했습니다: {detail}',

    'tab.scope': '파형',
    'tab.traces': '트레이스',
    'tab.screen': '원본 화면',
    'scope.hint': '휠: 시간 확대·축소 · 드래그: 이동 · 더블클릭: 처음 화면 · Shift+휠: 선택한 트레이스의 세로 배율',
    'scope.export': 'PNG 내보내기',
    'scope.layout': '레이아웃',
    'scope.layoutOriginal': '원래 배치 ({mode})',
    'nb.footerFirmware': '펌웨어 {version}',
    'nb.footerTraces': '트레이스 {count}개',
    'scope.error': '파형을 그리지 못했습니다: {detail}',
    'scope.loadError': '{name} 트레이스를 읽지 못했습니다: {message}',
    'traces.hint': '행을 펼치면 해당 트레이스의 WAVEDESC 헤더 값을 모두 볼 수 있습니다.',

    'col.trace': '트레이스',
    'col.label': '라벨',
    'col.points': '점 수',
    'col.segments': '세그먼트',
    'col.dt': 'dt',
    'col.dtTitle': '샘플 간격 (HORIZ_INTERVAL)',
    'col.t0': 't0',
    'col.t0Title': '트리거 기준 첫 점의 시각 (HORIZ_OFFSET)',
    'col.unit': '단위',
    'col.unitTitle': '세로축 단위 (VERTUNIT)',
    'col.gain': '게인',
    'col.gainTitle': 'VERTICAL_GAIN. 물리값 = 게인 × 원시값 − 오프셋',
    'col.offset': '오프셋',
    'col.offsetTitle': 'VERTICAL_OFFSET. 물리값 = 게인 × 원시값 − 오프셋',
    'col.view': '표시',
    'col.viewTitle': '오실로스코프 화면에 표시되어 있었는지 여부 (Setup.lss의 View)',
    'col.grid': '그리드',
    'col.gridTitle': '트레이스가 그려진 그리드 (Setup.lss의 UseGrid)',
    'col.warnings': '경고',

    'row.expand': '자세히 보기',
    'row.collapse': '접기',
    'cell.reading': '읽는 중…',
    'cell.on': '켜짐',
    'cell.off': '꺼짐',
    'cell.notOnGrid': '그리드 밖',

    'detail.size': '크기',
    'detail.position': '파일 내 위치 (바이트)',
    'detail.fileTime': '파일 시각',
    'detail.verScale': 'div당 세로 스케일 (Setup.lss)',
    'detail.verOffset': '세로 오프셋 (Setup.lss)',
    'detail.wavedesc': 'WAVEDESC 헤더 ({template})',

    'screen.none': '이 파일에는 원본 화면 이미지가 없습니다.',
    'screen.alt': '노트북을 저장할 때 캡처한 오실로스코프 화면',
    'screen.caption': '{name}, {width} × {height} 픽셀',

    'banner.dismiss': '닫기',
    'gpu.title': 'GPU 가속(WebGL 2)이 필요합니다.',
    'gpu.body': '이 브라우저에서는 WebGL 2를 사용할 수 없어 파형을 그릴 수 없습니다. 브라우저 설정에서 하드웨어 가속이 켜져 있는지 확인하거나 아래 브라우저 중 하나를 사용하세요.',
    'gpu.browsers': '지원하는 데스크톱 브라우저 (최신 버전 권장):',
    'gpu.minVersion': '{browser} {version} 이상',

    'error.empty': '빈 파일입니다: {name}',
    'error.notLnb': 'LabNotebook 파일이 아닙니다: {name}. Oahu는 .lnb 노트북과 .trc 파형 파일을 열 수 있습니다.',
    'error.zip': 'ZIP 압축 파일입니다: {name}. 예전 ZIP 형식의 노트북은 아직 열 수 없습니다. 압축 파일 안에 .lnb 파일이 있으면 압축을 풀고 그 파일을 여세요.',
    'error.truncated': '파일이 중간에 잘렸습니다: {name}. 복사가 도중에 끊겼을 수 있으니 원본에서 다시 복사해 주세요.',
    'error.readFailed': '파일을 열 수 없습니다: {name} ({detail})',
    'error.oneFile': '노트북은 한 번에 하나만 열 수 있어 {name} 파일만 열었습니다. 여러 파일을 한꺼번에 열려면 모두 .trc 파일이어야 합니다.',
    'error.trace': '이 트레이스를 읽을 수 없습니다: {detail}',
    'error.screen': '화면 이미지를 읽을 수 없습니다: {detail}',
  },
};

function storedLanguage() {
  try {
    const lang = globalThis.localStorage?.getItem(STORAGE_KEY);
    return lang && dictionaries[lang] ? lang : 'en';
  } catch {
    return 'en'; // storage can be blocked (privacy settings); fall back to the default
  }
}

let current = storedLanguage();

/** 'en' or 'ko'. */
export function getLanguage() {
  return current;
}

/** Switch the language and remember it. Unknown codes are ignored. */
export function setLanguage(lang) {
  if (!dictionaries[lang]) return;
  current = lang;
  try {
    globalThis.localStorage?.setItem(STORAGE_KEY, lang);
  } catch {
    // Storage blocked: the choice still holds for this page.
  }
}

/** Translate `key`, replacing {name} with vars.name. Falls back to English, then to the key. */
export function t(key, vars) {
  const text = dictionaries[current][key] ?? dictionaries.en[key] ?? key;
  if (!vars) return text;
  return text.replace(/\{(\w+)\}/g, (match, name) => (vars[name] === undefined ? match : String(vars[name])));
}

/** Update every element under `root` (and `root` itself) that has data-i18n or data-i18n-title. */
export function applyI18n(root = document) {
  const select = (attr) => [...(root.matches?.(`[${attr}]`) ? [root] : []), ...root.querySelectorAll(`[${attr}]`)];
  for (const node of select('data-i18n')) node.textContent = t(node.dataset.i18n);
  for (const node of select('data-i18n-title')) node.title = t(node.dataset.i18nTitle);
}
