// Fonction serveur Vercel : crée un paiement Chariow et renvoie l'adresse de paiement.
// La clé API secrète reste ICI (variable d'environnement CHARIOW_API_KEY).
// Elle ne doit jamais être écrite dans index.html ni dans un autre fichier du site.
//
// Variables d'environnement (Vercel > Settings > Environment Variables) :
//   CHARIOW_API_KEY     obligatoire. Clé créée dans Chariow (Paramètres > Clés API), droit « checkout.write ».
//   CHARIOW_PRODUCT_ID  facultatif. Par défaut : prd_bzhi4ab5 (ton guide).
//   SITE_URL            facultatif. Ex. https://ton-site.vercel.app (sinon l'adresse du site est détectée seule).

const API = "https://api.chariow.com/v1/checkout";
const PRODUIT_PAR_DEFAUT = "prd_bzhi4ab5";
const EMAIL = /^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/;

function texte(v, max) {
  return typeof v === "string" ? v.trim().slice(0, max) : "";
}

module.exports = async function handler(req, res) {
  res.setHeader("Cache-Control", "no-store");

  if (req.method !== "POST") {
    res.setHeader("Allow", "POST");
    return res.status(405).json({ error: "Méthode non autorisée." });
  }

  const cle = process.env.CHARIOW_API_KEY;
  if (!cle) {
    console.error("CHARIOW_API_KEY est absente des variables d'environnement.");
    return res.status(500).json({ error: "Service de paiement non configuré." });
  }

  // Adresse du site (pour la redirection après paiement et le contrôle d'origine)
  const hote = String(req.headers["x-forwarded-host"] || req.headers.host || "").split(",")[0].trim();
  let site = (process.env.SITE_URL || "").trim().replace(/\/+$/, "");
  if (!site) site = hote ? "https://" + hote : "";
  if (!site) return res.status(500).json({ error: "Adresse du site introuvable." });

  // Refuse les appels venant d'un autre site (anti-abus)
  const origine = req.headers.origin;
  if (origine) {
    let hOrigine = "";
    try { hOrigine = new URL(origine).host; } catch (_) {}
    let hSite = "";
    try { hSite = new URL(site).host; } catch (_) {}
    if (hOrigine !== hote && hOrigine !== hSite) {
      return res.status(403).json({ error: "Origine non autorisée." });
    }
  }

  let b = req.body;
  if (typeof b === "string") { try { b = JSON.parse(b); } catch (_) { b = null; } }
  if (!b || typeof b !== "object") return res.status(400).json({ error: "Requête invalide." });

  const first_name = texte(b.first_name, 60);
  const last_name = texte(b.last_name, 60);
  const email = texte(b.email, 120).toLowerCase();
  const tel = b.phone && typeof b.phone === "object" ? b.phone : {};
  const number = String(tel.number || "").replace(/\D/g, "").slice(0, 15);
  const country_code = String(tel.country_code || "").toUpperCase();

  if (!first_name) return res.status(400).json({ error: "Écris ton prénom." });
  if (!last_name) return res.status(400).json({ error: "Écris ton nom." });
  if (!EMAIL.test(email)) return res.status(400).json({ error: "Vérifie ton adresse e-mail." });
  if (number.length < 6 || !/^[A-Z]{2}$/.test(country_code)) {
    return res.status(400).json({ error: "Vérifie ton numéro de téléphone." });
  }

  const merci = site + "/merci.html";
  const corps = {
    product_id: process.env.CHARIOW_PRODUCT_ID || PRODUIT_PAR_DEFAUT,
    email,
    first_name,
    last_name,
    phone: { number, country_code },
    // Chariow renvoie le client ici une fois le paiement terminé
    redirect_url: merci + "?sale={sale_id}",
  };

  const ctrl = new AbortController();
  const minuteur = setTimeout(() => ctrl.abort(), 15000);
  let r, j;
  try {
    r = await fetch(API, {
      method: "POST",
      headers: { Authorization: "Bearer " + cle, "Content-Type": "application/json", Accept: "application/json" },
      body: JSON.stringify(corps),
      signal: ctrl.signal,
    });
    j = await r.json().catch(() => ({}));
  } catch (e) {
    console.error("Appel Chariow impossible :", e && e.name);
    return res.status(502).json({ error: "Paiement momentanément indisponible." });
  } finally {
    clearTimeout(minuteur);
  }

  const d = j && j.data ? j.data : {};

  if (r.ok && d.step === "payment" && d.payment && d.payment.checkout_url) {
    return res.status(200).json({ ok: true, url: d.payment.checkout_url });
  }
  if (r.ok && d.step === "completed") {
    return res.status(200).json({ ok: true, url: merci });
  }
  if (r.ok && d.step === "already_purchased") {
    return res.status(409).json({
      already: true,
      error: "Tu possèdes déjà ce guide. Regarde tes e-mails ou écris-nous sur WhatsApp.",
    });
  }
  if (r.status === 400 || r.status === 422) {
    console.error("Chariow a refusé les informations :", r.status, j && j.message);
    return res.status(400).json({ error: "Vérifie ton e-mail et ton numéro de téléphone." });
  }

  // 401, 403, 404, 429, 5xx... : problème de configuration ou de service, pas de la faute du client
  console.error("Réponse Chariow inattendue :", r.status, j && j.message, d && d.step);
  return res.status(502).json({ error: "Paiement momentanément indisponible." });
};
