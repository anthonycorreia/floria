// Visionneuse plein écran : photo agrandie, légende, précédente / suivante
// (flèches, clavier, glissement du doigt), fermeture par ×, Échap, fond ou retour.

let box = null;
let items = [];
let index = 0;
let startX = null;

function build() {
  box = document.createElement("div");
  box.className = "lightbox";
  box.hidden = true;
  box.setAttribute("role", "dialog");
  box.setAttribute("aria-modal", "true");
  box.setAttribute("aria-label", "Photo agrandie");
  box.innerHTML = `
    <button class="lb-close" data-lb="close" aria-label="Fermer">×</button>
    <button class="lb-nav lb-prev" data-lb="prev" aria-label="Photo précédente">‹</button>
    <figure class="lb-figure">
      <img class="lb-img" alt="">
      <figcaption class="lb-cap"></figcaption>
    </figure>
    <button class="lb-nav lb-next" data-lb="next" aria-label="Photo suivante">›</button>`;
  document.body.append(box);

  box.addEventListener("click", (e) => {
    const act = e.target.closest("[data-lb]")?.dataset.lb;
    if (act === "prev") return show(index - 1);
    if (act === "next") return show(index + 1);
    // Fermeture sur × ou en touchant le fond (pas l'image elle-même)
    if (act === "close" || !e.target.closest(".lb-img")) close();
  });
  box.addEventListener("touchstart", (e) => { startX = e.touches[0].clientX; }, { passive: true });
  box.addEventListener("touchend", (e) => {
    if (startX == null) return;
    const dx = e.changedTouches[0].clientX - startX;
    startX = null;
    if (Math.abs(dx) > 50) show(index + (dx < 0 ? 1 : -1));
  });
  document.addEventListener("keydown", (e) => {
    if (box.hidden) return;
    if (e.key === "Escape") close();
    else if (e.key === "ArrowLeft") show(index - 1);
    else if (e.key === "ArrowRight") show(index + 1);
  });
  // Le bouton « retour » du téléphone ferme la visionneuse au lieu de quitter la page
  window.addEventListener("popstate", () => { if (!box.hidden) hide(); });
}

function show(i) {
  index = (i + items.length) % items.length;
  const it = items[index];
  const img = box.querySelector(".lb-img");
  img.src = it.src;
  // Si une version plus grande existe, on l'affiche dès qu'elle est chargée
  if (it.big && it.big !== it.src) {
    const big = new Image();
    big.onload = () => { if (items[index] === it) img.src = it.big; };
    big.src = it.big;
  }
  img.alt = it.cap || "";
  box.querySelector(".lb-cap").textContent =
    (it.cap || "") + (items.length > 1 ? `  ·  ${index + 1}/${items.length}` : "");
  box.classList.toggle("single", items.length < 2);
}

function hide() {
  box.hidden = true;
  document.body.classList.remove("lb-open");
  box.querySelector(".lb-img").removeAttribute("src");
}

function close() {
  if (box.hidden) return;
  if (history.state?.lightbox) history.back(); // déclenche popstate → hide()
  else hide();
}

/** Ouvre la visionneuse. list : [{ src, big?, cap? }] */
export function openLightbox(list, i = 0) {
  if (!list.length) return;
  if (!box) build();
  items = list;
  show(i);
  if (box.hidden) {
    box.hidden = false;
    document.body.classList.add("lb-open");
    history.pushState({ lightbox: true }, "");
    box.querySelector(".lb-close").focus({ preventScroll: true });
  }
}

/** À appeler quand la page change, pour ne pas laisser la visionneuse ouverte. */
export function closeLightbox() {
  if (box && !box.hidden) hide();
}
