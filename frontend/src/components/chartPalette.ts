export function chartPalette() {
  const light = document.documentElement.dataset.theme === "light";
  const desk = document.documentElement.dataset.layout === "desk";
  return {
    text: light ? "#768298" : "#7d8ba0",
    axisText: light ? "#586980" : "#9aacc3",
    line: desk
      ? light
        ? "#e7ebe9"
        : "#303539"
      : light
        ? "#e6eaf0"
        : "#202b3a",
    bg: light ? "#ffffff" : desk ? "#1b1e21" : "#111924",
    movingAverages: light
      ? ["#303b4c", "#b72977", "#876307", "#7347b0", "#086da3", "#a54d14"]
      : ["#f3f5fb", "#f276b3", "#f3cc50", "#b292f0", "#40b8f0", "#f39a4c"],
    tooltip: light ? "#ffffff" : "#192332",
    tooltipText: light ? "#34435a" : "#dce6f5",
    provisional: light ? "#875b12" : "#efba55",
    volumeLow: light ? "#007688" : "#67d3e2",
    oscillatorAxis: light ? "#4f6681" : "#a5bcd5",
    oscillatorFirst: light ? "#856009" : "#f2cd72",
    oscillatorSecond: light ? "#355cca" : "#9eb3fa",
    oscillatorUpperZone: light ? "#e68a6d26" : "#ef786a25",
    oscillatorLowerZone: light ? "#57a89622" : "#45be9b22",
    reference: light ? "#7754b4" : "#b99afa",
    up: light ? "#d85151" : "#ed6865",
    down: light ? "#119573" : "#39bd9b",
    bollUpper: light ? "#ce4147" : "#f07178",
    bollMiddle: light ? "#00868f" : "#49c7db",
    bollLower: light ? "#228447" : "#57cc83",
    waveCorrection: light ? "#7754b4" : "#b292f0",
    waveTurning: light ? "#758496" : "#a0aec1",
    trendFocus: light ? "#792bb0" : "#e6b4ff",
    trendFocusText: light ? "#fff" : "#241333",
  };
}
