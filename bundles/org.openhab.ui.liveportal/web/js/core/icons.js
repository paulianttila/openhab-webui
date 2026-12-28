/**
 * Shared inline SVG icon helpers for Live Portal toolbar controls.
 */

function svgIcon(pathD, size = 15, extraClass = '') {
  const sizeClass = size === 14 ? 'icon-svg-sm' : 'icon-svg';
  const classes = extraClass ? `${sizeClass} ${extraClass}` : sizeClass;
  const customStyle = (size !== 14 && size !== 15) ? ` style="width: ${size}px; height: ${size}px;"` : '';
  return `<svg aria-hidden="true" viewBox="0 0 24 24" class="${classes}"${customStyle}><path d="${pathD}"/></svg>`;
}

export const Icons = {
  pause: (size = 15) => svgIcon('M6 19h4V5H6v14zm8-14v14h4V5h-4z', size),
  play: (size = 15) => svgIcon('M8 5v14l11-7z', size),
  copy: (size = 14) => svgIcon('M16 1H4c-1.1 0-2 .9-2 2v14h2V3h12V1zm3 4H8c-1.1 0-2 .9-2 2v14c0 1.1.9 2 2 2h11c1.1 0 2-.9 2-2V7c0-1.1-.9-2-2-2zm0 16H8V7h11v14z', size),
  check: (size = 14) => svgIcon('M9 16.17L4.83 12l-1.42 1.41L9 19 21 7l-1.41-1.41z', size, 'icon-svg-check'),
  sparkles: (size = 15) => svgIcon('M19 9l1.25-2.75L23 5l-2.75-1.25L19 1l-1.25 2.75L15 5l2.75 1.25L19 9zm-7.5.5L9 4 6.5 9.5 1 12l5.5 2.5L9 20l2.5-5.5L17 12l-5.5-2.5zM19 15l-1.25 2.75L15 19l2.75 1.25L19 23l1.25-2.75L23 19l-2.75-1.25L19 15z', size),
  code: (size = 15) => svgIcon('M9.4 16.6L4.8 12l4.6-4.6L8 6l-6 6 6 6 1.4-1.4zm5.2 0l4.6-4.6-4.6-4.6L16 6l6 6-6 6-1.4-1.4z', size)
};

export default Icons;
