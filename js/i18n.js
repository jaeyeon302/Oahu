// UI strings in English (default) and Korean.
// Static text in index.html carries data-i18n="key" (text), data-i18n-title="key" (tooltip) or
// data-i18n-label="key" (aria-label of icon-only buttons);
// dynamic text is built with t(key, vars). Variables are written {name}.

const STORAGE_KEY = 'oahu.lang';

export const dictionaries = {
  en: {
    // File menus in the top bar.
    'menu.open': 'Open',
    'menu.openTitle': 'Open a LabNotebook (.lnb), waveform files (.trc), an LNB session or a display preset',
    'menu.openFile': 'LNB / TRC file…',
    'menu.session': 'LNB session…',
    'menu.preset': 'Display preset…',
    'menu.save': 'Save',
    'menu.saveTitle': 'Save an LNB session, a display preset, data or an image of the screen',
    'menu.saveData': 'Data (.mat, .dat, CSV, original files)…',
    'menu.saveImage': 'Full scope with channel boxes (PNG, 2×)',
    'menu.saveImagePanes': 'Panes only (PNG, 2×)',
    'lang.label': 'Language',

    'empty.title': 'Drop a LabNotebook file here',
    'empty.body': 'Or choose Open ▸ LNB / TRC file (Ctrl+O, or ⌘O on a Mac). O‘ahu opens LabNotebook notebooks (.lnb) and waveform files (.trc); several .trc files open together.',
    'empty.choose': 'Choose a file',
    'empty.privacy': 'Files are read in this browser and never uploaded.',
    'drop.hint': 'Drop to open',

    'status.opening': 'Opening {name}…',
    'status.readingHeaders': 'Reading trace headers: {done} of {total}',
    'status.readingScreen': 'Reading the screen image…',
    'status.readingData': 'Reading traces to save: {done} of {total}',

    'nb.singleTrace': 'Single waveform file (.trc)',
    'nb.traceFiles': '{count} waveform files (.trc)',
    'note.raw': '{text}',
    'note.setupFailed': 'Setup.lss could not be read: {detail}',
    'note.recordFailed': 'XPortRecord.xml could not be read: {detail}',
    'note.lastPreset': 'Your last display preset was applied.',
    'note.memory': 'This notebook is too large to keep all its samples in memory. Some samples are read from the file again when you zoom in, so those views can take a moment to draw.',
    'note.readError': 'The file can no longer be read (it may have been moved, changed or deleted), so zoomed-in views show reduced detail where samples were not in memory. Open the file again to see every sample.',
    'note.triggerFallback': '{name}: some segments have no valid trigger time, so they are shown from the record’s start time (HORIZ_OFFSET).',
    'note.renamed': 'Some traces have the same name as another trace, so they are shown as {names}.',
    'note.undrawable': 'Trace {name}: {detail}',

    'tab.scope': 'Scope',
    'tab.traces': 'Traces',
    'tab.screen': 'Original screen',
    'scope.hint': 'Wheel: zoom time/frequency · Drag: zoom area · Alt+drag or sideways scroll: pan · Shift+wheel: scale selected/all traces · Double-click: reset',
    'scope.layout': 'Layout',
    'brand.home': 'O‘ahu home',
    'trace.editTitle': 'Edit trace {name}',
    'trace.name': 'Signal name',
    'trace.scale': 'Scale ({unit}/div)',
    'trace.center': 'Center value ({unit})',
    'trace.label': 'Label',
    'trace.labelShow': 'Show label on the waveform',
    'trace.labelBox': 'Show box around the label',
    'trace.labelText': 'Label text',
    'trace.time': 'Time',
    'trace.follow': 'Follow the timebase',
    // A trace whose horizontal axis is not time (an FFT in Hz): its own window in that unit.
    'trace.frequency': 'Frequency',
    'trace.frequencyPerDiv': 'Frequency/div ({unit})',
    'trace.frequencyCenter': 'Center frequency ({unit})',
    'trace.horizontal': 'Horizontal',
    'trace.horizontalPerDiv': 'Horizontal/div ({unit})',
    'trace.horizontalCenter': 'Horizontal center ({unit})',
    'trace.wholeRecord': 'Whole record',
    'trace.deleteZoom': 'Delete zoom',
    'trace.pane': 'Pane',
    'trace.copyTo': 'Copy scale and center to',
    'trace.copyNone': 'None',
    // Zoom dialog (R15): opened by dragging a zoom area on a pane.
    'zoom.editTitle': 'Zoom: choose the waveforms to zoom',
    'zoom.title': 'Zoom',
    'zoom.waveforms': 'Waveforms',
    'zoom.showIn': 'Show in',
    'zoom.pane': 'Pane {pane}',
    'zoom.ok': 'OK',
    'zoom.noneChosen': 'Choose at least one waveform.',
    'trace.hint': 'Name: LaTeX allowed, e.g. $i_{a}$. Numbers: 0.5, 500m, 2k, 1e-3.',
    'trace.hintLabel': 'Name and label: LaTeX allowed, e.g. $i_{a}$. An empty label text shows the signal name. Numbers: 0.5, 500m, 2k, 1e-3.',
    'trace.browseDescriptions': 'Browse…',
    'trace.apply': 'Apply',
    'trace.close': 'Close',
    'trace.cancel': 'Cancel',
    'trace.invalidScale': 'Enter a positive number, e.g. 7.5 or 500m.',
    'trace.invalidNumber': 'Enter a number, e.g. -9.9 or 180.',
    'trace.line': 'Line',
    'trace.lineWidth': 'Line width (px)',
    'trace.thinner': 'Thinner line',
    'trace.thicker': 'Thicker line',
    'trace.drawAs': 'Draw as',
    'trace.modeLine': 'Line',
    'trace.modeDots': 'Dots',
    'trace.invalidLineWidth': 'Enter a width from {min} to {max}.',
    'timebase.editTitle': 'Edit the timebase',
    'timebase.title': 'Timebase',
    'timebase.perDiv': 'Time/div (s)',
    'timebase.center': 'Center time (s)',
    'timebase.hint': 'Center time: the time at the middle of the screen. Numbers: 20m, 500u, 1e-3.',
    'timebase.invalidPerDiv': 'Enter a positive time, e.g. 20m or 500u.',
    'timebase.invalidCenter': 'Enter a time, e.g. 0, 60m or -1.5u.',
    'timebase.tooWide': 'The time/div can be at most {max}.',
    'timebase.noTime': 'No trace is in time, so there is no time window to set.',
    'timebase.reset': 'Reset view',
    'timebase.resetTitle': 'Every window (time, or an FFT’s frequency) back to where it started (a double-click on a pane does this for the windows of its traces; the timebase window moves every pane that follows it)',
    'scope.layoutOriginal': 'Original ({mode})',
    'scope.zeroLevels': 'Show zero levels',
    // Pane legends (time/div and the traces' scales, inside each pane) and their popover.
    'legend.button': 'Legend of pane {pane}: pane type, position, arrangement, zero levels, font size',
    'legend.editTitle': 'Legend of pane {pane}',
    'legend.title': 'Pane {pane} legend',
    'legend.position': 'Position',
    'legend.tl': 'Top left',
    'legend.tr': 'Top right',
    'legend.bl': 'Bottom left',
    'legend.br': 'Bottom right',
    'legend.arrangement': 'Arrangement',
    'legend.1xN': 'One row',
    'legend.2xN': 'Two rows',
    'legend.Nx1': 'One column',
    'legend.fontSize': 'Font size (px)',
    'legend.fontSmaller': 'Decrease font size',
    'legend.fontLarger': 'Increase font size',
    'legend.fontNote': 'Applies to all panes',
    'legend.decimationNote': 'Show XY decimation note',
    'legend.invalidFont': 'Enter a whole number from {min} to {max}.',
    // Scope tab toolbar: Display ▾ (js/trace-editor.js openDisplayEditor), for all panes at once.
    'display.button': 'Display',
    'display.buttonTitle': 'Display options of all panes: font and grid dots',
    'display.title': 'Display (all panes)',
    'display.font': 'Font',
    'display.font.sans': 'Sans-serif (Pretendard)',
    'display.font.latex': 'LaTeX (New Computer Modern)',
    'display.font.times': 'Times New Roman',
    'display.fontNote': 'All text on the panes: legends, labels, markers, texts',
    'display.gridDots': 'Grid dots',
    'display.percent': '{value}%',
    'nb.footerFirmware': 'FW {version}',
    'nb.footerTrace': '{count} trace',
    'nb.footerTraces': '{count} traces',
    'scope.error': 'The waveforms could not be drawn: {detail}',
    'scope.loadError': 'Trace {name} could not be read: {message}',
    'scope.imageNoRoom': 'the panes have no room on the screen. Make the window larger.',
    'scope.workerError': 'the trace reader (a web worker) could not start or stopped. Check the network connection and reload the page.',
    'scope.fontError': 'The LaTeX font (New Computer Modern) could not be loaded, so the panes use Times New Roman for now. Check the network connection: the font is loaded again the next time you choose LaTeX or save an image.',
    'scope.readFailed': 'read failed', // a pane legend: in place of the trace's value per division
    'scope.contextLost': 'The waveforms cannot be drawn right now: the browser lost its graphics (WebGL) context. They come back when the browser restores it. If they do not, save an LNB session and open the file again.',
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
    'screen.caption': '{name}, {width} × {height}\u202fpx', // narrow gap before a unit (format.js)

    'banner.dismiss': 'Close',
    // Open ▸ Display preset / LNB session: values the file had that were invalid and left out.
    'banner.ignored': '{count} invalid value(s) in this file were ignored; the rest was applied.',
    'banner.details': 'Details',
    'banner.more': '… and {count} more',
    'unsaved.title': 'Discard unsaved changes?',
    'unsaved.body': 'The annotations and edits made since this notebook was opened or its LNB session was last saved will be lost. Save ▸ LNB session keeps them.',
    'unsaved.cancel': 'Cancel',
    'unsaved.discard': 'Discard',
    'footer.before': 'This web Labnote viewer was prompted by ', // + the jaeyeonpark.kr link
    'footer.after': ' and implemented by Claude.',
    'footer.maui.before': 'O‘ahu is an unofficial viewer. Teledyne LeCroy’s official LabNotebook software is ', // + the MAUI Studio link
    'footer.maui.after': '.',
    'gpu.title': 'GPU acceleration (WebGL 2) is required.',
    'gpu.body': 'WebGL 2 is not available in this browser, so waveforms cannot be drawn. Check that hardware acceleration is turned on in the browser settings, or use one of the browsers below.',
    'gpu.browsers': 'Supported desktop browsers (a current version is recommended):',
    'gpu.minVersion': '{browser} {version}+',

    'error.empty': 'The file is empty: {name}',
    'error.notLnb': 'Not a LabNotebook file: {name}. O‘ahu opens .lnb notebooks and .trc waveform files.',
    'error.zip': '{name} is a ZIP archive. Legacy ZIP notebooks are not supported yet; if the archive holds .lnb files, extract them and open those.',
    'error.truncated': '{name} is truncated: the file ends before its contents do. The copy may have been interrupted; copy it again from the original.',
    'error.readFailed': 'Could not open {name}: {detail}',
    'error.oneFile': 'Only one notebook can be open at a time; opened {name}. Several files open together only when all of them are .trc files.',
    'error.otherFiles': 'Only .lnb and .trc files can be opened; opened {name}.',
    'error.folder': 'Folders cannot be opened: {name}. Open the .lnb or .trc files themselves instead.',
    'error.trace': 'Could not read this trace: {detail}',
    'error.screen': 'Could not read the screen image: {detail}',
    'error.image': 'Could not save the image: {detail}',
  },

  ko: {
    'menu.open': '열기',
    'menu.openTitle': 'LabNotebook(.lnb), 파형 파일(.trc), LNB 세션 또는 표시 프리셋 열기',
    'menu.openFile': 'LNB / TRC 파일…',
    'menu.session': 'LNB 세션…',
    'menu.preset': '표시 프리셋…',
    'menu.save': '저장',
    'menu.saveTitle': 'LNB 세션, 표시 프리셋, 데이터 또는 화면 이미지 저장',
    'menu.saveData': '데이터(.mat, .dat, CSV, 원본 파일)…',
    'menu.saveImage': '전체 파형 화면 · 채널 박스 포함 (PNG, 2×)',
    'menu.saveImagePanes': 'Pane 영역만 (PNG, 2×)',
    'lang.label': '언어',

    'empty.title': 'LabNotebook 파일을 여기에 끌어다 놓으세요',
    'empty.body': '또는 열기 ▸ LNB / TRC 파일을 고르세요(Ctrl+O, Mac은 ⌘O). LabNotebook 노트북(.lnb)과 파형 파일(.trc)을 열 수 있으며, .trc 파일은 여러 개를 한꺼번에 열 수 있습니다.',
    'empty.choose': '파일 선택',
    'empty.privacy': '파일은 이 브라우저 안에서만 읽으며 어디에도 업로드하지 않습니다.',
    'drop.hint': '놓으면 파일을 엽니다',

    'status.opening': '{name} 여는 중…',
    'status.readingHeaders': '트레이스 헤더 읽는 중: {total}개 중 {done}개',
    'status.readingScreen': '화면 이미지 읽는 중…',
    'status.readingData': '저장할 트레이스 읽는 중: {total}개 중 {done}개',

    'nb.singleTrace': '단일 파형 파일(.trc)',
    'nb.traceFiles': '파형 파일(.trc) {count}개',
    'note.raw': '{text}',
    'note.setupFailed': 'Setup.lss 파일을 읽지 못했습니다: {detail}',
    'note.recordFailed': 'XPortRecord.xml 파일을 읽지 못했습니다: {detail}',
    'note.lastPreset': '마지막으로 쓴 표시 프리셋을 적용했습니다.',
    'note.memory': '이 노트북은 너무 커서 모든 샘플을 메모리에 둘 수 없습니다. 확대할 때 일부 샘플을 파일에서 다시 읽으므로 그 화면은 조금 늦게 그려질 수 있습니다.',
    'note.readError': '파일을 더 이상 읽을 수 없습니다(옮겨졌거나 바뀌었거나 지워졌을 수 있음). 메모리에 없던 샘플은 확대해도 줄인 세부로만 그려집니다. 모든 샘플을 보려면 파일을 다시 여세요.',
    'note.triggerFallback': '{name}: 일부 세그먼트의 트리거 시각이 없거나 잘못되어 기록 시작 시각(HORIZ_OFFSET)부터 표시합니다.',
    'note.renamed': '다른 트레이스와 이름이 같은 트레이스가 있어 다음 이름으로 표시합니다: {names}.',
    'note.undrawable': '{name} 트레이스: {detail}',

    'tab.scope': '파형',
    'tab.traces': '트레이스',
    'tab.screen': '원본 화면',
    'scope.hint': '휠: 시간(FFT는 주파수) 확대·축소 · 드래그: 확대 영역 · Alt+드래그 또는 가로 스크롤: 이동 · Shift+휠: 선택한 트레이스(없으면 그 Pane의 트레이스)의 배율 · 더블클릭: 처음 화면',
    'scope.layout': '레이아웃',
    'brand.home': 'O‘ahu 처음 화면',
    'trace.editTitle': '{name} 트레이스 편집',
    'trace.name': '신호명',
    'trace.scale': '배율 ({unit}/div)',
    'trace.center': '중앙값 ({unit})',
    'trace.label': '레이블',
    'trace.labelShow': '파형에 레이블 표시',
    'trace.labelBox': '레이블 상자 표시',
    'trace.labelText': '레이블 내용',
    'trace.time': '시간',
    'trace.follow': '타임베이스 따르기',
    'trace.frequency': '주파수',
    'trace.frequencyPerDiv': '주파수/div ({unit})',
    'trace.frequencyCenter': '중앙 주파수 ({unit})',
    'trace.horizontal': '가로축',
    'trace.horizontalPerDiv': '가로축/div ({unit})',
    'trace.horizontalCenter': '가로축 중앙 ({unit})',
    'trace.wholeRecord': '기록 전체',
    'trace.deleteZoom': '확대 파형 삭제',
    'trace.pane': 'Pane',
    'trace.copyTo': '배율과 중앙값을 복사할 트레이스',
    'trace.copyNone': '없음',
    'zoom.editTitle': '확대: 확대할 파형 고르기',
    'zoom.title': '확대',
    'zoom.waveforms': '파형',
    'zoom.showIn': '표시할 Pane',
    'zoom.pane': '{pane}번 Pane',
    'zoom.ok': '확인',
    'zoom.noneChosen': '파형을 하나 이상 고르세요.',
    'trace.hint': '신호명은 LaTeX 사용 가능(예: $i_{a}$). 숫자는 0.5, 500m, 2k, 1e-3처럼 입력합니다.',
    'trace.hintLabel': '신호명과 레이블은 LaTeX 사용 가능(예: $i_{a}$). 레이블 내용을 비우면 신호명을 표시합니다. 숫자는 0.5, 500m, 2k, 1e-3처럼 입력합니다.',
    'trace.browseDescriptions': '설명 보기',
    'trace.apply': '적용',
    'trace.close': '닫기',
    'trace.cancel': '취소',
    'trace.invalidScale': '0보다 큰 숫자를 입력하세요. 예: 7.5, 500m',
    'trace.invalidNumber': '숫자를 입력하세요. 예: -9.9, 180',
    'trace.line': '선',
    'trace.lineWidth': '선 굵기 (px)',
    'trace.thinner': '선 가늘게',
    'trace.thicker': '선 굵게',
    'trace.drawAs': '그리는 방식',
    'trace.modeLine': '선',
    'trace.modeDots': '점',
    'trace.invalidLineWidth': '{min}부터 {max}까지의 굵기를 입력하세요.',
    'timebase.editTitle': '타임베이스 편집',
    'timebase.title': '타임베이스',
    'timebase.perDiv': '시간/div (s)',
    'timebase.center': '중앙 시간 (s)',
    'timebase.hint': '중앙 시간은 화면 가운데의 시간입니다. 숫자는 20m, 500u, 1e-3처럼 입력합니다.',
    'timebase.invalidPerDiv': '0보다 큰 시간을 입력하세요. 예: 20m, 500u',
    'timebase.invalidCenter': '시간을 입력하세요. 예: 0, 60m, -1.5u',
    'timebase.tooWide': '시간/div는 {max}까지 입력할 수 있습니다.',
    'timebase.noTime': '시간 축 트레이스가 없어 정할 시간 범위가 없습니다.',
    'timebase.reset': '처음 화면으로',
    'timebase.resetTitle': '모든 가로축 범위(시간, FFT의 주파수)를 처음 상태로 되돌립니다(Pane을 더블클릭하면 그 Pane의 트레이스가 쓰는 범위만 되돌립니다. 타임베이스 범위는 그것을 따르는 모든 Pane에서 함께 바뀝니다)',
    'scope.layoutOriginal': '원래 배치 ({mode})',
    'scope.zeroLevels': '0 위치 표시',
    'legend.button': '{pane}번 Pane 범례: Pane 종류, 위치, 배치, 0 위치 표시, 글자 크기',
    'legend.editTitle': '{pane}번 Pane 범례',
    'legend.title': '{pane}번 Pane 범례',
    'legend.position': '위치',
    'legend.tl': '왼쪽 위',
    'legend.tr': '오른쪽 위',
    'legend.bl': '왼쪽 아래',
    'legend.br': '오른쪽 아래',
    'legend.arrangement': '배치',
    'legend.1xN': '한 줄',
    'legend.2xN': '두 줄',
    'legend.Nx1': '한 열',
    'legend.fontSize': '글자 크기 (px)',
    'legend.fontSmaller': '글자 크기 줄이기',
    'legend.fontLarger': '글자 크기 키우기',
    'legend.fontNote': '모든 Pane에 적용됩니다',
    'legend.decimationNote': 'XY 샘플 생략 안내 표시',
    'legend.invalidFont': '{min}부터 {max}까지의 정수를 입력하세요.',
    'display.button': '표시',
    'display.buttonTitle': '모든 Pane의 표시 설정: 글꼴, 격자 점선',
    'display.title': '표시 (모든 Pane)',
    'display.font': '글꼴',
    'display.font.sans': '고딕 (Pretendard)',
    'display.font.latex': 'LaTeX (New Computer Modern)',
    'display.font.times': 'Times New Roman',
    'display.fontNote': 'Pane 위의 모든 글자: 범례, 레이블, 마커, 텍스트',
    'display.gridDots': '격자 점선',
    'display.percent': '{value}%',
    'nb.footerFirmware': '펌웨어 {version}',
    'nb.footerTrace': '트레이스 {count}개',
    'nb.footerTraces': '트레이스 {count}개',
    'scope.error': '파형을 그리지 못했습니다: {detail}',
    'scope.loadError': '{name} 트레이스를 읽지 못했습니다: {message}',
    'scope.imageNoRoom': '화면에 Pane을 그릴 자리가 없습니다. 창을 키우세요.',
    'scope.workerError': '트레이스를 읽는 작업(웹 워커)을 시작하지 못했거나 작업이 멈췄습니다. 네트워크 연결을 확인하고 페이지를 다시 불러오세요.',
    'scope.fontError': 'LaTeX 글꼴(New Computer Modern)을 불러오지 못해 Pane에 우선 Times New Roman을 씁니다. 네트워크 연결을 확인하세요. 다음에 LaTeX를 고르거나 이미지를 저장할 때 글꼴을 다시 불러옵니다.',
    'scope.readFailed': '읽기 실패',
    'scope.contextLost': '브라우저가 그래픽(WebGL) 컨텍스트를 잃어 지금은 파형을 그릴 수 없습니다. 브라우저가 컨텍스트를 되살리면 다시 그려집니다. 되살아나지 않으면 LNB 세션을 저장한 뒤 파일을 다시 여세요.',
    'traces.hint': '행을 펼치면 해당 트레이스의 WAVEDESC 헤더 값을 모두 볼 수 있습니다.',

    'col.trace': '트레이스',
    'col.label': '레이블',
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
    'banner.ignored': '이 파일의 잘못된 값 {count}개를 무시하고 나머지를 적용했습니다.',
    'banner.details': '자세히',
    'banner.more': '… 외 {count}개',
    'unsaved.title': '저장하지 않은 변경 내용을 버릴까요?',
    'unsaved.body': '이 노트북을 연 뒤(또는 LNB 세션을 마지막으로 저장한 뒤) 만든 주석과 편집 내용이 사라집니다. 저장 ▸ LNB 세션으로 보관할 수 있습니다.',
    'unsaved.cancel': '취소',
    'unsaved.discard': '버리기',
    'footer.before': '이 웹 Labnote 뷰어는 ', // + the jaeyeonpark.kr link
    'footer.after': '의 요청으로 Claude가 구현했습니다.',
    'footer.maui.before': 'O‘ahu는 비공식 뷰어입니다. Teledyne LeCroy의 공식 LabNotebook 소프트웨어는 ', // + the MAUI Studio link
    'footer.maui.after': '입니다.',
    'gpu.title': 'GPU 가속(WebGL 2)이 필요합니다.',
    'gpu.body': '이 브라우저에서는 WebGL 2를 사용할 수 없어 파형을 그릴 수 없습니다. 브라우저 설정에서 하드웨어 가속이 켜져 있는지 확인하거나 아래 브라우저 중 하나를 사용하세요.',
    'gpu.browsers': '지원하는 데스크톱 브라우저 (최신 버전 권장):',
    'gpu.minVersion': '{browser} {version} 이상',

    'error.empty': '빈 파일입니다: {name}',
    'error.notLnb': 'LabNotebook 파일이 아닙니다: {name}. O‘ahu는 .lnb 노트북과 .trc 파형 파일을 열 수 있습니다.',
    'error.zip': 'ZIP 압축 파일입니다: {name}. 예전 ZIP 형식의 노트북은 아직 열 수 없습니다. 압축 파일 안에 .lnb 파일이 있으면 압축을 풀고 그 파일을 여세요.',
    'error.truncated': '파일이 중간에 잘렸습니다: {name}. 복사가 도중에 끊겼을 수 있으니 원본에서 다시 복사해 주세요.',
    'error.readFailed': '파일을 열 수 없습니다: {name} ({detail})',
    'error.oneFile': '노트북은 한 번에 하나만 열 수 있어 {name} 파일만 열었습니다. 여러 파일을 한꺼번에 열려면 모두 .trc 파일이어야 합니다.',
    'error.otherFiles': '.lnb 파일과 .trc 파일만 열 수 있어 {name} 파일만 열었습니다.',
    'error.folder': '폴더는 열 수 없습니다: {name}. 폴더 안의 .lnb 또는 .trc 파일을 여세요.',
    'error.trace': '이 트레이스를 읽을 수 없습니다: {detail}',
    'error.screen': '화면 이미지를 읽을 수 없습니다: {detail}',
    'error.image': '이미지를 저장하지 못했습니다: {detail}',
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

/** A language was chosen on this computer (stored), not only the default. */
export function hasStoredLanguage() {
  try {
    return Boolean(dictionaries[globalThis.localStorage?.getItem(STORAGE_KEY)]);
  } catch {
    return false;
  }
}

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
  for (const node of select('data-i18n-label')) node.setAttribute('aria-label', t(node.dataset.i18nLabel));
}
