// The landing's static layout: every scroll-driven part at rest, the pinned chapters stacked as plain
// sections. One string, used twice by the page: inside @media (prefers-reduced-motion: reduce), and
// inside <noscript> together with NO_JS (no glass, no scroll lock, the hero visible).

export const STATIC_LAYOUT = `
[data-drive]{opacity:1!important;transform:none!important}
[data-pin-root]{height:auto!important}
[data-pin-stage]{position:relative!important;top:auto!important;height:auto!important;overflow:visible!important}
[data-pin-persist]{position:relative!important;inset:auto!important}
[data-pin-only],[data-tint]{display:none!important}
[data-chapter]{position:relative!important;inset:auto!important}
[data-chapter]>div{height:auto!important;padding-top:2.5rem!important;padding-bottom:2.5rem!important;align-content:start!important}
[data-vis]{position:relative!important;inset:auto!important}
`;

export const NO_JS = `
#wf-intro{display:none!important}
html,body{overflow:visible!important}
[data-reveal]{opacity:1!important;transform:none!important}
`;
