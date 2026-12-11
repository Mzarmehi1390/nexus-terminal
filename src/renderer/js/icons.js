(() => {
  'use strict';

  // The icon set: Font Awesome Free, loaded from its own package with the interface.
  // icon(name) returns an <i> element that inherits the button's colour.
  const FA = {
    x: 'fa-xmark',
    eraser: 'fa-eraser',
    columns: 'fa-table-columns',
    rows: 'fa-table-columns',
    square: 'fa-stop',
    maximize: 'fa-up-right-and-down-left-from-center',
    minimize: 'fa-down-left-and-up-right-to-center',
    compare: 'fa-code-compare',
    keyboard: 'fa-keyboard',
    swap: 'fa-right-left',
    menu: 'fa-bars',
    'chevrons-left': 'fa-angles-left',
    'chevron-up': 'fa-chevron-up',
    'chevron-down': 'fa-chevron-down',
    'arrow-left': 'fa-arrow-left',
    'arrow-right': 'fa-arrow-right',
    rotate: 'fa-rotate-right',
    theme: 'fa-circle-half-stroke',
    settings: 'fa-gear',
  };

  function icon(name, size) {
    const i = document.createElement('i');
    i.className = 'fa-solid ' + (FA[name] || 'fa-square');
    i.setAttribute('aria-hidden', 'true');
    if (name === 'rows') i.style.transform = 'rotate(90deg)'; // split down, from the same glyph
    if (size) i.style.fontSize = size + 'px';
    return i;
  }

  window.NexusIcons = { icon };
})();
