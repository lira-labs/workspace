(function (window) {
  'use strict';

  /**
   * Galinho animado em Pixel Art SVG (sem dependências externas).
   * Estados: 'idle' | 'listening' | 'thinking' | 'talking'
   */
  function createGalinhoSvg(size = 56) {
    const px = Number(size) || 56;
    return `
      <svg class="galo-pixel-svg" width="${px}" height="${px}" viewBox="0 0 24 24" shape-rendering="crispEdges" aria-hidden="true">
        <!-- Rabo colorido de frevo -->
        <rect x="2" y="11" width="2" height="3" fill="#EF4444"/>
        <rect x="1" y="13" width="2" height="3" fill="#FFD100"/>
        <rect x="2" y="15" width="2" height="2" fill="#10B981"/>
        <rect x="3" y="13" width="2" height="3" fill="#00A8E8"/>

        <!-- Crista vermelha -->
        <g class="galo-crest">
          <rect x="9" y="2" width="2" height="2" fill="#EF4444"/>
          <rect x="11" y="1" width="2" height="3" fill="#DC2626"/>
          <rect x="13" y="2" width="2" height="2" fill="#EF4444"/>
          <rect x="15" y="3" width="1" height="2" fill="#DC2626"/>
        </g>

        <!-- Cabeça amarela -->
        <rect x="8" y="4" width="8" height="7" fill="#FACC15"/>
        <rect x="7" y="5" width="1" height="5" fill="#FACC15"/>
        <rect x="16" y="5" width="1" height="5" fill="#EAB308"/>

        <!-- Headset azul do Grafoparada -->
        <rect x="7" y="4" width="1" height="5" fill="#0A3D91"/>
        <rect x="8" y="3" width="7" height="1" fill="#1456C2"/>
        <rect x="6" y="6" width="2" height="3" fill="#1D4ED8"/>
        <rect x="7" y="7" width="1" height="1" fill="#FFD100"/>
        <!-- Microfone do headset -->
        <rect x="7" y="9" width="2" height="1" fill="#1E293B"/>
        <rect x="9" y="10" width="3" height="1" fill="#334155"/>

        <!-- Olho esquerdo e direito (piscam no CSS) -->
        <g class="galo-eyes">
          <rect x="10" y="6" width="2" height="2" fill="#0F172A"/>
          <rect x="10" y="6" width="1" height="1" fill="#FFFFFF"/>
          <rect x="14" y="6" width="2" height="2" fill="#0F172A"/>
          <rect x="14" y="6" width="1" height="1" fill="#FFFFFF"/>
        </g>

        <!-- Bico superior -->
        <rect x="16" y="7" width="3" height="1" fill="#F97316"/>
        <rect x="16" y="8" width="2" height="1" fill="#EA580C"/>
        <!-- Bico inferior (abre e fecha quando fala!) -->
        <rect class="galo-beak-bottom" x="16" y="9" width="2" height="1" fill="#C2410C"/>

        <!-- Barbela vermelha -->
        <rect x="14" y="10" width="2" height="2" fill="#DC2626"/>

        <!-- Colete azul Grafoparada RMR -->
        <rect x="7" y="11" width="9" height="7" fill="#0A3D91"/>
        <rect x="8" y="11" width="7" height="6" fill="#1456C2"/>
        <!-- Faixa amarela no colete -->
        <rect x="8" y="15" width="7" height="1" fill="#FFD100"/>
        <!-- Crachá / Pin branco -->
        <rect x="12" y="12" width="2" height="2" fill="#FFFFFF"/>

        <!-- Asinha esquerda animada -->
        <g class="galo-wing">
          <rect x="5" y="12" width="2" height="4" fill="#FACC15"/>
          <rect x="5" y="15" width="2" height="1" fill="#EF4444"/>
        </g>

        <!-- Patinhas animadas -->
        <g class="galo-leg-left">
          <rect x="9" y="18" width="1" height="3" fill="#F97316"/>
          <rect x="8" y="21" width="3" height="1" fill="#EA580C"/>
        </g>
        <g class="galo-leg-right">
          <rect x="13" y="18" width="1" height="3" fill="#F97316"/>
          <rect x="12" y="21" width="3" height="1" fill="#EA580C"/>
        </g>
      </svg>
    `;
  }

  function setGaloMood(mood) {
    const valid = ['idle', 'listening', 'thinking', 'talking', 'walking'].includes(mood) ? mood : 'idle';
    if (typeof document === 'undefined') return;
    document.querySelectorAll('.galo-mascot-wrap').forEach((el) => {
      el.classList.remove('mood-idle', 'mood-listening', 'mood-thinking', 'mood-talking', 'mood-walking');
      el.classList.add(`mood-${valid}`);
    });
    const statusEl = document.getElementById('galo-live-status');
    if (statusEl) {
      const labels = {
        idle: 'Pronto para ajudar na RMR',
        listening: 'Ouvindo você agora…',
        thinking: 'Consultando linhas e rotas…',
        talking: 'Falando com você…',
        walking: 'Acompanhando sua viagem…'
      };
      statusEl.textContent = labels[valid];
    }
  }

  window.GalinhoSprite = {
    createSvg: createGalinhoSvg,
    setMood: setGaloMood
  };
})(window);
