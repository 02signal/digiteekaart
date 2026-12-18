// Ühine Organization-sõlm kõigile Ettevõtluskeskus OÜ saitidele (üks olem, üks @id).
// sameAs sisaldab ainult identiteedi lehti (ametlik sait, äriregister), mitte sõsarsaite.
export const organizationId = "https://www.ettevotluskeskus.ee/#organization";

export const organizationNode = {
  "@type": "Organization",
  "@id": organizationId,
  name: "Ettevõtluskeskus",
  legalName: "Ettevõtluskeskus OÜ",
  url: "https://www.ettevotluskeskus.ee/",
  sameAs: [
    "https://www.ettevotluskeskus.ee/",
    "https://ariregister.rik.ee/est/company/14127891"
  ]
};

// Selle saidi kontakt käib teenuse juurde, mitte ühise organisatsiooni sõlme:
// ühine sõlm peab olema igal saidil sama.
export const siteContactChannel = {
  "@type": "ServiceChannel",
  servicePhone: {
    "@type": "ContactPoint",
    contactType: "customer support",
    telephone: "+37258180435",
    email: "info@02signal.ai",
    areaServed: "EE",
    availableLanguage: ["et"]
  }
};
