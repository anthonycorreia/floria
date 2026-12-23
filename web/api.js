// Appels au serveur Floria. La session est un cookie protégé, envoyé automatiquement
// par le navigateur : le JavaScript de la page n'y a jamais accès.

export class AuthError extends Error {}

/**
 * @param {string} method  GET, POST, PUT, DELETE
 * @param {string} path    ex. "plants", "care/Bellis%20perennis"
 * @param {object|Blob} [body]  objet (envoyé en JSON) ou image brute
 */
export async function api(method, path, body) {
  const headers = { "X-Floria": "1" };   // exigé par le serveur pour toute modification
  let payload;
  if (body instanceof Blob) {
    payload = body;
    headers["Content-Type"] = body.type || "image/jpeg";
  } else if (body !== undefined) {
    payload = JSON.stringify(body);
    headers["Content-Type"] = "application/json";
  }
  let resp;
  try {
    resp = await fetch("api/" + path, { method, headers, body: payload });
  } catch {
    throw new Error("serveur injoignable");
  }
  const data = await resp.json().catch(() => ({}));
  if (resp.status === 401 && path !== "login") {
    window.dispatchEvent(new Event("floria:logged-out"));
    throw new AuthError(data.error || "Connexion requise");
  }
  if (!resp.ok) throw new Error(data.error || `erreur ${resp.status}`);
  return data;
}

/** Adresse d'une photo enregistrée sur le serveur (protégée par la session). */
export const photoUrl = (id) => `api/photos/${encodeURIComponent(id)}`;
