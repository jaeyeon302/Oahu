// Topic headings reuse the app's translated labels wherever they name a control.
const SECTIONS = [
  ['help.open', [
    ['menu.open', 'help.openMenu'],
    ['menu.openFile', 'help.openFile'],
    ['empty.choose', 'help.chooseFile'],
  ], ['help.openSession', 'help.openPreset']],
  ['help.read', [
    ['tab.scope', 'help.scope'],
    ['tab.traces', 'help.traces'],
    ['tab.screen', 'help.screen'],
    ['help.fileInfoTitle', 'help.fileInfo'],
    ['lang.label', 'help.language'],
  ]],
  ['help.view', [
    ['scope.layout', 'help.layout'],
    ['pane.types', 'help.paneTypes'],
    ['display.button', 'help.display'],
    ['help.legendTitle', 'help.legend'],
    ['help.gesturesTitle', 'help.gestures'],
    ['help.zoomTitle', 'help.zoom'],
  ]],
  ['help.traceInfo', [
    ['help.traceBoxTitle', 'help.traceBox'],
    ['help.traceToggleTitle', 'help.traceToggle'],
    ['help.traceStyleTitle', 'help.traceStyle'],
    ['help.traceMoveTitle', 'help.traceMove'],
    ['help.resolutionTitle', 'help.resolution'],
    ['descriptors.timebase', 'help.timebase'],
    ['descriptors.trigger', 'help.trigger'],
  ]],
  ['help.annotate', [
    ['annotate.select', 'help.select'],
    ['annotate.arrow', 'help.arrow'],
    ['annotate.line', 'help.line'],
    ['annotate.rect', 'help.rectangle'],
    ['annotate.ellipse', 'help.circle'],
    ['annotate.text', 'help.text'],
    ['annotate.undo', 'help.undo'],
    ['annotate.redo', 'help.redo'],
  ]],
  ['help.analysis', [
    ['measure.button', 'help.measure'],
    ['fcEditor.newFunction', 'help.function'],
    ['fcEditor.eres.apply', 'help.eres'],
  ]],
  ['help.save', [
    ['menu.save', 'help.saveMenu'],
    ['menu.saveData', 'help.saveData'],
    ['menu.saveImage', 'help.saveImage'],
    ['menu.saveImagePanes', 'help.saveImagePanes'],
  ], ['help.saveSession', 'help.savePreset']],
  ['help.support', [
    ['help.shortcutsTitle', 'help.shortcuts'],
    ['help.fileErrorTitle', 'help.fileError'],
    ['help.missingScreenTitle', 'help.missingScreen'],
    ['help.missingPlotTitle', 'help.missingPlot'],
  ]],
];

const FILE_OPTIONS = [
  ['menu.session', 'help.sessionPurpose'],
  ['menu.preset', 'help.presetPurpose'],
];

export const I18N = {
  en: {
    'help.button': 'Help',
    'help.title': 'O‘ahu Help',
    'help.close': 'Close',
    'help.topics': 'Help topics',
    'help.sessionPurpose': 'Resume work on the same notebook',
    'help.presetPurpose': 'Reuse display settings across notebooks',

    'help.open': 'Opening files',
    'help.openMenu': 'Use Open to load a waveform file, an LNB session, or a display preset. You can open one notebook at a time.',
    'help.openFile': 'Open a LabNotebook (.lnb) or a waveform (.trc). Choose several .trc files at once to view them together. The shortcut is Ctrl+O (⌘O on Mac).',
    'help.openSession': 'Open the original waveform files, then load the .oahu.json session to restore your annotations, zoom ranges, zoom traces, and trace settings.',
    'help.openPreset': 'Open any waveform file, then load the .preset.json to apply the saved layout, trace colors, line widths, and pane font.',
    'help.chooseFile': 'From the start screen, click Choose a file. You can also drop an .lnb or one or more .trc files anywhere in the app.',

    'help.read': 'Reading the interface',
    'help.scope': 'View waveforms, adjust the pane layout, zoom in, and add annotations. The trace boxes below the plots let you control each trace.',
    'help.traces': 'Check each trace’s sample count, segments, sample interval (dt), start time (t0), and units. Expand a row to inspect its WAVEDESC header.',
    'help.screen': 'View the oscilloscope screenshot embedded in the LabNotebook when the file was saved.',
    'help.fileInfoTitle': 'File information and warnings',
    'help.fileInfo': 'Look above the notebook for warnings, such as missing trigger times or unreadable data. The line below it lists available file and instrument information.',
    'help.language': 'Choose EN or 한국어 in the top bar to change the app and Help language. Your browser remembers the choice.',

    'help.view': 'Waveform display and navigation',
    'help.layout': 'Choose the original oscilloscope layout or a grid of panes. When you return to a larger grid, traces with a pane in that grid return to it.',
    'help.paneTypes': 'Choose a plot for each pane. Time shows waveforms along the horizontal axis, XY plots Y against X, and 3D plots X, Y, and Z. Choose a trace for each axis in XY or 3D. In 3D, drag to rotate and scroll to zoom.',
    'help.display': 'Change the font, Textbox settings, and grid-dot opacity for all panes. Textbox controls the border, background, and white text outline of legends, annotations, and labels. Adjust the outline width from 1 to 4 px. Changes appear as you make them.',
    'help.legendTitle': 'Legends and zero levels',
    'help.legend': 'Use the legend to read trace names and scales. Click it to change its position or arrangement, set the pane type, or control zero-level markers in a Time pane.',
    'help.gesturesTitle': 'Zoom, pan, and reset',
    'help.gestures': 'In a Time pane, scroll to zoom around the pointer. Scroll sideways or Alt-drag (Option-drag on Mac) to pan. Shift+wheel changes the vertical scale of the selected trace, or all traces in the pane if none is selected. Double-click to reset the horizontal view.',
    'help.zoomTitle': 'Zoom traces (Zc)',
    'help.zoom': 'With Select active, drag across a Time pane. In the Zoom dialog, choose the source traces and a destination pane. Each new Zc trace has its own horizontal window and vertical scale.',

    'help.traceInfo': 'Traces and instrument settings',
    'help.traceBoxTitle': 'Trace boxes',
    'help.traceBox': 'The boxes below the plots show the trace ID, signal name, and scale. Click a box to open its editor. Use Enter or F2 when the box has keyboard focus.',
    'help.traceToggleTitle': 'Trace on/off button',
    'help.traceToggle': 'Click the power button in a trace box to show or hide the waveform. The box dims when the trace is off.',
    'help.traceStyleTitle': 'Signal name, scale, and style',
    'help.traceStyle': 'In the trace editor, change the signal name, scale, center value, label, color, or line style. Enclose math in dollar signs, as in $i_a$, and choose Apply to keep your changes.',
    'help.traceMoveTitle': 'Moving traces and assigning axes',
    'help.traceMove': 'Drag a trace box onto a Time pane to move it, or onto an axis slot to assign it in an XY or 3D pane. Drop it on another trace box to copy its scale and center value.',
    'help.resolutionTitle': 'Resolution (HD)',
    'help.resolution': 'The resolution box reports the nominal vertical resolution in bits. High-resolution waveforms can show an HD heading.',
    'help.timebase': 'Click the Timebase box below the panes to set the shared time per division and center time. Reset view restores the original horizontal window for the timebase and for traces with their own window.',
    'help.trigger': 'The Trigger box shows acquisition settings saved by the oscilloscope, such as the trigger source, level, and slope, when available.',

    'help.annotate': 'Annotations and editing',
    'help.select': 'Press S or Esc to switch to Select. Click an annotation to edit it, drag it or its handles to move or resize it, or press Delete or Backspace to remove it.',
    'help.arrow': 'Press A and drag to draw an arrow. Hold Shift to snap it to 45° increments.',
    'help.line': 'Press L and drag to draw a line. Hold Shift to snap it to 45° increments.',
    'help.rectangle': 'Press R and drag between opposite corners to draw a rectangle.',
    'help.circle': 'Press C and drag to draw an ellipse. Hold Shift for a circle.',
    'help.text': 'Press T and click a pane to add text. Double-click a text annotation to edit it. Use Enter for a new line or Ctrl+Enter (⌘Enter on Mac) to finish.',
    'help.undo': 'Step back through changes such as edits to annotations or creating zoom traces. Use Ctrl+Z (⌘Z on Mac).',
    'help.redo': 'Reapply a change you undid. Use Ctrl+Shift+Z or Ctrl+Y (⌘⇧Z on Mac).',

    'help.analysis': 'Waveform analysis',
    'help.measure': 'Show the measurement table from the Scope toolbar. Choose a measurement column (P1, P2, and so on) to edit its parameter, source, and range. The default range follows the source’s current view.',
    'help.function': 'Open a trace box and choose New function… to create an Fc trace. Choose an operation such as Sum or FFT, set its inputs, and create the result as a separate trace.',
    'help.eres': 'Open a channel’s trace box and choose Apply ERes… to create a smoothed Fc trace from the saved samples. The result uses an estimate of the oscilloscope’s ERes filter.',

    'help.save': 'Saving and exporting',
    'help.saveMenu': 'Use Save to keep your work as an LNB session, reuse its appearance as a display preset, export waveform data, or capture the Scope view as a PNG.',
    'help.saveSession': 'The .oahu.json stores this notebook’s annotations, zoom ranges, zoom traces, function definitions, measurement slots, and trace settings. Keep the original waveform files with the session so you can reopen it.',
    'help.savePreset': 'The .preset.json stores display settings such as the grid layout, trace colors, pane font, and measurement table visibility and statistics preferences.',
    'help.saveData': 'Choose traces, a range, and an export format. Export .mat or .dat data or the notebook’s original files. With the Measure table visible, choose Measurements (CSV) to export its values.',
    'help.saveImage': 'Save the current panes, annotations, and channel and timebase boxes as a PNG at twice the display resolution. The image includes the measurement table when it is visible.',
    'help.saveImagePanes': 'Save the pane area at twice the display resolution. The image includes the plots, legends, annotations, and zero-level markers.',

    'help.support': 'Shortcuts and troubleshooting',
    'help.shortcutsTitle': 'Keyboard shortcuts',
    'help.shortcuts': 'Open a file with Ctrl+O (⌘O on Mac). On the Scope tab, S selects and A, L, R, C, and T switch annotation tools. Ctrl+D (⌘D on Mac) duplicates the selected annotation. Tool shortcuts are available outside text fields, menus, and dialogs.',
    'help.fileErrorTitle': 'File does not open',
    'help.fileError': 'Check that the file ends in .lnb or .trc and is fully copied. If a ZIP contains .lnb files, extract them first and open an .lnb directly. The banner above the notebook shows the reason when available.',
    'help.missingScreenTitle': 'Original screen image is missing',
    'help.missingScreen': 'The Original screen tab needs a screenshot saved in the LabNotebook. You can view traces from files with or without a saved screenshot.',
    'help.missingPlotTitle': 'Waveform is missing',
    'help.missingPlot': 'Check the power button on the trace box and which pane holds the trace. If the app reports WebGL 2 is unavailable, enable hardware acceleration in your browser. Use the Traces tab to inspect the file’s trace headers.',
  },
  ko: {
    'help.button': '도움말',
    'help.title': 'O‘ahu 도움말',
    'help.close': '닫기',
    'help.topics': '도움말 목차',
    'help.sessionPurpose': '같은 노트북에서 작업 이어가기',
    'help.presetPurpose': '여러 노트북에 같은 표시 설정 적용',

    'help.open': '파일 열기',
    'help.openMenu': '열기 메뉴에서 파형 파일, LNB 세션, 표시 프리셋을 불러옵니다. 노트북은 한 번에 하나씩 열 수 있습니다.',
    'help.openFile': 'LabNotebook(.lnb)이나 파형 파일(.trc)을 엽니다. .trc 파일을 여러 개 선택하면 한 화면에 표시됩니다. 단축키는 Ctrl+O(Mac은 ⌘O)입니다.',
    'help.openSession': '원본 파형 파일을 먼저 연 다음 .oahu.json 세션을 불러오면 주석, 확대 범위, 확대 트레이스, 트레이스 설정이 복원됩니다.',
    'help.openPreset': '적용할 파형 파일을 연 다음 .preset.json을 불러오면 저장한 레이아웃, 트레이스 색, 선 굵기, Pane 글꼴이 적용됩니다.',
    'help.chooseFile': '시작 화면에서 파일 선택을 누르세요. .lnb 파일 하나나 .trc 파일 한 개 이상을 앱 화면 어디에든 끌어다 놓아도 열립니다.',

    'help.read': '화면 읽기',
    'help.scope': '파형을 보고 Pane 배치를 바꾸거나, 구간을 확대하고 주석을 달 수 있습니다. 그래프 아래의 트레이스 상자에서 트레이스별 설정을 조절합니다.',
    'help.traces': '트레이스의 샘플 수, 세그먼트, 샘플 간격(dt), 시작 시각(t0), 단위를 확인합니다. 행을 펼치면 WAVEDESC 헤더를 볼 수 있습니다.',
    'help.screen': 'LabNotebook을 저장할 때 함께 기록된 오실로스코프 화면을 보여줍니다.',
    'help.fileInfoTitle': '파일 정보와 경고',
    'help.fileInfo': '노트북 위에는 트리거 시각 누락이나 데이터 읽기 오류 등의 경고가 표시됩니다. 맨 아래 줄에는 확인할 수 있는 파일 정보와 계측기 정보가 표시됩니다.',
    'help.language': '상단의 EN 또는 한국어를 누르면 앱과 도움말의 언어가 바뀝니다. 브라우저가 선택한 언어를 기억합니다.',

    'help.view': '파형 보기와 조작',
    'help.layout': '오실로스코프의 원래 배치 또는 행과 열로 나눈 Pane 배치를 고릅니다. 더 큰 배치로 돌아가면 자리가 생긴 트레이스가 원래 Pane으로 돌아갑니다.',
    'help.paneTypes': 'Pane마다 표시 방식을 고릅니다. 시간 Pane은 가로축을 따라 파형을, XY는 X에 대한 Y를, 3D는 X·Y·Z를 그립니다. XY와 3D에서는 축마다 트레이스를 고릅니다. 3D에서는 드래그하면 회전하고 휠을 굴리면 확대됩니다.',
    'help.display': '모든 Pane의 글꼴, 텍스트 상자 모양, 격자 점선 진하기를 조절합니다. 텍스트 상자 설정은 범례, 주석, 레이블의 상자 테두리와 배경, 흰색 글자 외곽선에 적용됩니다. 외곽선 두께는 1~4 px로 조절할 수 있습니다. 바꾼 값은 바로 적용됩니다.',
    'help.legendTitle': '범례와 영점 표시',
    'help.legend': '범례에서 신호 이름과 배율을 확인합니다. 범례를 클릭하면 위치, 배열, Pane 종류와 시간 Pane의 영점 표시를 설정할 수 있습니다.',
    'help.gesturesTitle': '확대·이동·초기화',
    'help.gestures': '시간 Pane에서 휠을 굴리면 포인터를 중심으로 확대·축소합니다. 가로 스크롤이나 Alt+드래그(Mac은 Option+드래그)로 이동합니다. Shift+휠은 선택한 트레이스의 세로 배율을 바꾸고, 선택한 트레이스가 없으면 해당 Pane의 모든 트레이스에 적용합니다. 더블클릭하면 가로 표시 범위가 초기화됩니다.',
    'help.zoomTitle': '확대 트레이스(Zc)',
    'help.zoom': '선택 도구로 시간 Pane에서 확대할 구간을 드래그하세요. 확대 창에서 원본 트레이스와 표시할 Pane을 고르면, 가로 범위와 세로 배율을 따로 조절할 수 있는 Zc 트레이스가 생성됩니다.',

    'help.traceInfo': '트레이스와 장비 정보',
    'help.traceBoxTitle': '트레이스 상자',
    'help.traceBox': '그래프 아래 상자에서 트레이스 ID, 신호 이름, 배율을 확인합니다. 상자를 클릭하거나 포커스를 둔 상태에서 Enter나 F2를 누르면 편집기가 열립니다.',
    'help.traceToggleTitle': '트레이스 켜기/끄기',
    'help.traceToggle': '상자의 전원 버튼을 눌러 파형을 표시하거나 숨깁니다. 파형이 꺼지면 해당 상자가 흐리게 표시됩니다.',
    'help.traceStyleTitle': '신호 이름·배율·스타일',
    'help.traceStyle': '트레이스 편집기에서 신호 이름, 배율, 중앙값, 레이블, 색, 선 모양을 바꿉니다. $i_a$처럼 달러 기호로 감싸면 수식으로 표시됩니다. 적용을 눌러 변경을 반영하세요.',
    'help.traceMoveTitle': 'Pane 이동과 축 지정',
    'help.traceMove': '트레이스 상자를 시간 Pane에 놓으면 파형을 옮기고, XY 또는 3D Pane의 축 슬롯에 놓으면 해당 축에 배정합니다. 다른 트레이스 상자에 놓으면 배율과 중앙값을 복사합니다.',
    'help.resolutionTitle': '분해능(HD)',
    'help.resolution': '분해능 상자는 공칭 세로 분해능을 비트 단위로 보여줍니다. 고분해능 파형에서는 HD가 표시될 수 있습니다.',
    'help.timebase': 'Timebase 상자를 클릭하면 공통 시간/div와 중앙 시간을 바꿀 수 있습니다. 처음 화면으로를 누르면 공통 범위와 각 트레이스의 개별 가로 범위가 처음 상태로 돌아갑니다.',
    'help.trigger': '노트북에 정보가 있으면 오실로스코프가 기록한 트리거 소스, 레벨, 기울기 등의 획득 설정을 보여줍니다.',

    'help.annotate': '주석과 편집',
    'help.select': 'S 또는 Esc로 선택 도구를 켭니다. 주석을 클릭해 편집하고, 주석이나 조절점을 드래그해 위치나 크기를 바꿀 수 있습니다. Delete 또는 Backspace를 누르면 지워집니다.',
    'help.arrow': 'A를 누르고 드래그하면 화살표를 그립니다. Shift를 누른 채 드래그하면 각도가 45° 단위로 맞춰집니다.',
    'help.line': 'L을 누르고 드래그하면 선을 그립니다. Shift를 누른 채 드래그하면 각도가 45° 단위로 맞춰집니다.',
    'help.rectangle': 'R을 누르고 한 모서리에서 반대쪽 모서리까지 드래그하면 사각형을 그립니다.',
    'help.circle': 'C를 누르고 드래그하면 타원을 그립니다. Shift를 누른 채 드래그하면 원을 그립니다.',
    'help.text': 'T를 누르고 Pane을 클릭하면 텍스트를 추가합니다. 기존 텍스트를 더블클릭하면 편집할 수 있습니다. Enter로 줄을 바꾸고 Ctrl+Enter(Mac은 ⌘Enter)로 편집을 마칩니다.',
    'help.undo': '주석 편집이나 확대 트레이스 추가 등의 작업을 한 단계 되돌립니다. 단축키는 Ctrl+Z(Mac은 ⌘Z)입니다.',
    'help.redo': '되돌린 작업을 다시 적용합니다. 단축키는 Ctrl+Shift+Z 또는 Ctrl+Y(Mac은 ⌘⇧Z)입니다.',

    'help.analysis': '파형 분석',
    'help.measure': '파형 툴바의 측정을 누르면 측정 표가 표시됩니다. P1, P2 등의 열을 선택해 측정 항목, 소스, 범위를 바꿉니다. 기본 범위는 소스의 현재 표시 범위를 따릅니다.',
    'help.function': '트레이스 상자를 열고 새 함수…를 선택하면 Fc 트레이스를 만들 수 있습니다. 합이나 FFT 등의 연산과 입력을 고른 뒤 결과를 별도 트레이스로 표시합니다.',
    'help.eres': '채널의 트레이스 상자에서 ERes 적용…을 선택하면 저장된 샘플을 평활한 Fc 트레이스를 만듭니다. 오실로스코프의 ERes 필터를 근사하는 방식입니다.',

    'help.save': '저장과 내보내기',
    'help.saveMenu': '저장 메뉴에서 LNB 세션과 표시 프리셋을 저장하고, 파형 데이터 또는 파형 화면의 PNG 이미지를 내보냅니다.',
    'help.saveSession': '이 노트북의 주석, 확대 범위, 확대 트레이스, 함수 정의, 측정 슬롯, 트레이스 설정을 .oahu.json에 저장합니다. 작업을 다시 열려면 원본 파형 파일도 함께 보관하세요.',
    'help.savePreset': '격자 레이아웃, 트레이스 색, Pane 글꼴, 측정 표의 표시 여부와 통계 설정 등 화면 표시 설정을 .preset.json에 저장합니다.',
    'help.saveData': '트레이스, 범위, 형식을 고르면 .mat, .dat 또는 노트북의 원본 파일을 내보낼 수 있습니다. 측정 표를 켠 상태에서 측정값(CSV)을 선택하면 표의 값을 저장합니다.',
    'help.saveImage': '현재 Pane, 주석, 채널 상자, 타임베이스 상자를 화면 해상도의 두 배로 PNG에 저장합니다. 측정 표가 보이면 함께 포함됩니다.',
    'help.saveImagePanes': 'Pane 영역을 화면 해상도의 두 배로 저장합니다. 그래프, 범례, 주석, 영점 표시가 포함됩니다.',

    'help.support': '단축키와 문제 해결',
    'help.shortcutsTitle': '키보드 단축키',
    'help.shortcuts': 'Ctrl+O(Mac은 ⌘O)로 파일을 엽니다. 파형 탭에서는 S로 선택 도구를, A·L·R·C·T로 주석 도구를 고릅니다. Ctrl+D(Mac은 ⌘D)로 선택한 주석을 복제합니다. 입력란, 메뉴, 대화상자 밖에서 도구 단축키를 사용할 수 있습니다.',
    'help.fileErrorTitle': '파일이 열리지 않을 때',
    'help.fileError': '확장자가 .lnb 또는 .trc인지, 복사가 끝난 파일인지 확인하세요. ZIP 안에 .lnb 파일이 있다면 압축을 풀고 .lnb 파일을 직접 여세요. 원인을 확인할 수 있으면 노트북 위에 표시됩니다.',
    'help.missingScreenTitle': '원본 화면 이미지가 없을 때',
    'help.missingScreen': '원본 화면 탭을 보려면 LabNotebook에 스크린샷이 저장되어 있어야 합니다. 이미지 유무와 관계없이 저장된 트레이스는 볼 수 있습니다.',
    'help.missingPlotTitle': '파형이 표시되지 않을 때',
    'help.missingPlot': '트레이스 상자의 전원 버튼과 배정된 Pane을 확인하세요. WebGL 2를 사용할 수 없다는 안내가 뜨면 브라우저에서 하드웨어 가속을 켜세요. 트레이스 탭에서 파일의 트레이스 헤더를 확인할 수 있습니다.',
  },
};

export function bindHelpDialog(dialog, trigger) {
  const nav = dialog.querySelector('.help-nav');
  const picker = dialog.querySelector('#help-topic');
  const content = dialog.querySelector('.help-content');
  const localizedElement = (tag, key) => {
    const node = document.createElement(tag);
    node.dataset.i18n = key;
    return node;
  };

  const sections = SECTIONS.map(([title, topics, fileDescriptions], index) => {
    const section = document.createElement('section');
    section.id = `help-section-${index}`;
    const heading = localizedElement('h3', title);
    heading.id = `${section.id}-title`;
    section.append(heading);
    if (fileDescriptions) {
      const comparison = document.createElement('dl');
      comparison.className = 'help-file-options';
      for (const [i, [name, purpose]] of FILE_OPTIONS.entries()) {
        const option = document.createElement('div');
        const body = document.createElement('dd');
        body.append(localizedElement('strong', purpose), localizedElement('p', fileDescriptions[i]));
        option.append(localizedElement('dt', name), body);
        comparison.append(option);
      }
      section.append(comparison);
    }

    const list = document.createElement('dl');
    for (const [name, description] of topics) {
      const topic = document.createElement('div');
      topic.append(localizedElement('dt', name), localizedElement('dd', description));
      list.append(topic);
    }
    section.append(list);
    content.append(section);

    const button = localizedElement('button', title);
    button.type = 'button';
    button.setAttribute('aria-controls', section.id);
    button.addEventListener('click', () => selectTopic(index));
    nav.append(button);

    const option = localizedElement('option', title);
    option.value = String(index);
    picker.append(option);
    return { button, section, heading };
  });

  function selectTopic(index) {
    for (const [i, { button, section }] of sections.entries()) {
      button.setAttribute('aria-current', String(i === index));
      section.hidden = i !== index;
    }
    picker.value = String(index);
    content.setAttribute('aria-labelledby', sections[index].heading.id);
    content.scrollTop = 0;
  }

  selectTopic(0);
  picker.addEventListener('change', () => selectTopic(Number(picker.value)));
  trigger.addEventListener('click', () => dialog.showModal());
  dialog.addEventListener('close', () => { if (!dialog.open) trigger.focus({ preventScroll: true }); });
}
