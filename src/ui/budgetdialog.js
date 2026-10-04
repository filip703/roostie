import { BUDGET_GOLV, BUDGET_KNAPPAR, giltigBudget, budgetRad, bekraftaText } from './budget.js'

/** Budget-dialogen (rad 2573). Svarar med ett tal ≥ golvet, eller null om Filip avbryter. */
export function visaBudgetDialog(app, trad, nuvarande) {
  return new Promise((klar) => {
    const ruta = document.createElement('div')
    ruta.className = 'budgetdialog'
    ruta.innerHTML = `
      <div class="panel budgetdialog-kort" role="dialog" aria-modal="true" aria-label="Budget för ${trad}">
        <h3>Budget — ${trad}</h3>
        <p class="budgetdialog-nu">${budgetRad(nuvarande)}</p>
        <div class="budgetdialog-knappar">${BUDGET_KNAPPAR.map((n) => `<button class="btn" data-n="${n}">${n}</button>`).join('')}</div>
        <label>Eget värde (minst ${BUDGET_GOLV})<input type="number" min="${BUDGET_GOLV}" step="10" inputmode="numeric" /></label>
        <p class="budgetdialog-fraga" aria-live="polite"></p>
        <div class="budgetdialog-val"><button class="btn" data-av>Avbryt</button><button class="btn primary" data-ok disabled>Sätt</button></div>
      </div>`
    const fraga = ruta.querySelector('.budgetdialog-fraga')
    const ok = ruta.querySelector('[data-ok]')
    const inmat = ruta.querySelector('input')
    let valt = null
    const stang = (v) => { ruta.remove(); klar(v) }
    const valj = (varde) => {
      valt = giltigBudget(varde)
      ok.disabled = valt == null
      fraga.textContent = valt != null ? bekraftaText(trad, valt, nuvarande) : varde === '' ? '' : `Under golvet — minst ${BUDGET_GOLV}`
    }
    ruta.querySelectorAll('[data-n]').forEach((b) => b.addEventListener('click', () => { inmat.value = b.dataset.n; valj(b.dataset.n) }))
    inmat.addEventListener('input', () => valj(inmat.value))
    ok.addEventListener('click', () => valt != null && stang(valt))
    ruta.querySelector('[data-av]').addEventListener('click', () => stang(null))
    ruta.addEventListener('click', (e) => e.target === ruta && stang(null))
    ruta.addEventListener('keydown', (e) => e.key === 'Escape' && stang(null))
    app.appendChild(ruta)
    inmat.focus()
  })
}
