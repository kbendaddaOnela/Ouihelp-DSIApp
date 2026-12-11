// Correspondance figée « liste de diffusion ONELA → groupe dynamique ONELA qui
// l'alimente », issue du fichier groupes_noms.xlsx fourni par la DSI le 11/12/2026
// (colonnes GUID-Groupe, GUID-DL, GUID-Groupe_Nom, GUID-DL_Nom, GUID-DL_Mail).
//
// Les listes Exchange ne peuvent pas contenir un groupe de sécurité dynamique :
// côté ONELA, leurs membres sont recopiés depuis ces groupes. Côté Ouihelp, le
// groupe dynamique équivalent (`ONELA - SG-DYN-<x>`, même convention que le module
// Ximi) est poussé dans Google par la synchro SCIM Entra → Google : c'est CE groupe
// Google qui doit porter l'adresse @onela.com de la liste.
//
// Le nom du groupe Ouihelp vient du fichier corresp.xlsx (feuille DL-ONELA, colonne
// « Groupe DYN OH ») et non d'une règle : les noms ne suivent pas toujours ceux d'ONELA
// (coquille `RA-NORD_NORMENDIE_EST` côté ONELA). La coquille NORMENDIE du fichier côté Ouihelp
// a été corrigée dans Entra Ouihelp le 11/12/2026 : la table suit le nom corrigé (NORMANDIE).
// Deux listes (.Agences, .Directeursregionaux) n'ont pas de groupe dynamique ONELA
// mais sont rattachées à un groupe Ouihelp.
//
// Une liste absente de cette table n'a pas de groupe dynamique : l'app propose de
// créer directement un groupe Google avec les mêmes membres.

export interface DynamicGroupMapping {
  /** Objet Entra du groupe dynamique sur le tenant ONELA (null : la liste n'a pas de groupe dynamique ONELA) */
  onelaGroupId: string | null
  onelaGroupName: string | null
  /** Objet Entra de la liste (ExternalDirectoryObjectId côté Exchange) ; null = rattachement par adresse */
  listId: string | null
  listName: string
  listEmail: string
  /** Groupe dynamique Ouihelp, nom exact du fichier corresp.xlsx (colonne « Groupe DYN OH ») */
  ouihelpGroup: string
}

export const DL_DYNAMIC_GROUPS: DynamicGroupMapping[] = [
  { onelaGroupId: 'd9521685-605f-418e-8aed-51ef3af648a6', onelaGroupName: 'SG-DYN-ONELA-DSI', listId: 'f7857b22-ea1e-4096-97f0-87e2bd272a6c', listName: '.Service DSI', listEmail: 'service-dsi@onela.com', ouihelpGroup: 'ONELA - SG-DYN-DSI' },
  { onelaGroupId: 'cab9e1a3-d4b2-45c8-8904-641ea4db2c48', onelaGroupName: 'SG-DYN-ONELA-DR-IDF_EST', listId: '4a112ca8-6fe5-46a3-b03a-f97c45f796e3', listName: '.Resp IDF Est', listEmail: 'resp_idf-est@onela.com', ouihelpGroup: 'ONELA - SG-DYN-DR-IDF_EST' },
  { onelaGroupId: 'a409764e-aec6-4107-82b0-c92d14b6a5bf', onelaGroupName: 'SG-DYN-ONELA-DR-IDF_OUEST', listId: '5e8a1467-c7d8-4bee-8db6-f18fd8ae39ba', listName: '.Resp IDF Ouest', listEmail: 'resp_idf-ouest@onela.com', ouihelpGroup: 'ONELA - SG-DYN-DR-IDF_OUEST' },
  { onelaGroupId: 'ccdacbb6-ab26-4b89-b0de-cdb07683f52f', onelaGroupName: 'SG-DYN-ONELA-DR-Nord_Normandie_EST', listId: '5d2fcaf2-735d-4e37-8036-f3cec96ef070', listName: '.Resp Nord Normandie EST', listEmail: 'resp_nord-normandie@onela.com', ouihelpGroup: 'ONELA - SG-DYN-DR-Nord_Normandie_EST' },
  { onelaGroupId: 'bc8b7ece-65c6-45e6-b8a6-b94ff25cf5dd', onelaGroupName: 'SG-DYN-ONELA-DR-Ouest_Sud-Ouest', listId: 'ae2062ee-8877-4bcb-b8d9-87e1d1168a73', listName: '.Resp Ouest Sud Ouest', listEmail: 'resp_ouest-sud-ouest@onela.com', ouihelpGroup: 'ONELA - SG-DYN-DR-Ouest_Sud-Ouest' },
  { onelaGroupId: '849f85c7-d53f-4d1a-b12f-42ea8bc73129', onelaGroupName: 'SG-DYN-ONELA-DR-Rhône_Alpes', listId: '5046d53a-284f-41df-8556-ba94dd09db80', listName: '.Resp RHONE ALPES', listEmail: 'resp-rhone-alpes@onela.com', ouihelpGroup: 'ONELA - SG-DYN-DR-Rhône_Alpes' },
  { onelaGroupId: '74dcb413-9b27-4a76-9968-fed13d712f4c', onelaGroupName: 'SG-DYN-ONELA-DR-SUD_EST', listId: '1e695865-f1ac-4094-990c-ffae131acdcb', listName: '.Resp Sud Est', listEmail: 'resp_sud-est@onela.com', ouihelpGroup: 'ONELA - SG-DYN-DR-SUD_EST' },
  { onelaGroupId: '7672cbb0-7ed3-4a7f-9183-00466e971746', onelaGroupName: 'SG-DYN-ONELA-FINANCE-ADV', listId: 'b8b92794-738c-4c45-936a-42f585cad6d5', listName: '.ADV', listEmail: 'adv@onela.com', ouihelpGroup: 'ONELA - SG-DYN-FINANCE-ADV' },
  { onelaGroupId: '0e3a86e8-5a12-4fc7-8a12-120fa6650e99', onelaGroupName: 'SG-DYN-ONELA-FINANCE-ADV-IDF_EST', listId: '52d7f92d-eb34-481d-b96f-854da2430030', listName: '.ADV-IDF-Est', listEmail: 'advregion1@onela.com', ouihelpGroup: 'ONELA - SG-DYN-FINANCE-ADV-IDF_EST' },
  { onelaGroupId: '72f5ea0e-0d7c-4b82-aac0-06b87f288ac2', onelaGroupName: 'SG-DYN-ONELA-FINANCE-ADV-IDF_OUEST', listId: '174a5324-c358-446e-a241-5d13d87961e5', listName: '.ADV-IDF-OUEST', listEmail: 'advregion2@onela.com', ouihelpGroup: 'ONELA - SG-DYN-FINANCE-ADV-IDF_OUEST' },
  { onelaGroupId: '2df8fed2-4722-4848-965e-28bd4f65792a', onelaGroupName: 'SG-DYN-ONELA-FINANCE-ADV-OUEST_NORMANDIE_NORD_EST', listId: 'dc636b44-86f5-465e-87cb-6491ef15749d', listName: '.ADV-OUEST-NORMANDIE-NORD EST', listEmail: 'advregion5@onela.com', ouihelpGroup: 'ONELA - SG-DYN-FINANCE-ADV-OUEST_NORMANDIE_NORD_EST' },
  { onelaGroupId: '48ba1535-5ca5-4d71-a437-d5e7907ac111', onelaGroupName: 'SG-DYN-ONELA-FINANCE-ADV-SUD_EST', listId: '104d667d-adee-450f-81a9-c3410db3f042', listName: '.ADV-SUD-Est', listEmail: 'advregion3@onela.com', ouihelpGroup: 'ONELA - SG-DYN-FINANCE-ADV-SUD_EST' },
  { onelaGroupId: 'ad1b56f8-a08e-4965-ad97-ab3af0a6cb4f', onelaGroupName: 'SG-DYN-ONELA-FINANCE-CDG', listId: '9d4f92d3-4419-4304-805a-105461ed98e8', listName: '.cdg', listEmail: 'cdg@onela.com', ouihelpGroup: 'ONELA - SG-DYN-FINANCE-CDG' },
  { onelaGroupId: '7533c032-0dd0-411f-ab11-e2c80c54eefe', onelaGroupName: 'SG-DYN-ONELA-RA-IDF_EST', listId: 'a7881d80-9643-423a-a7c0-54c31d7a339d', listName: '.RA IDF EST', listEmail: 'ra-idf-est@onela.com', ouihelpGroup: 'ONELA - SG-DYN-RA-IDF_EST' },
  { onelaGroupId: '0e1fd71c-a22d-4b0a-ac2e-6d8feb537e24', onelaGroupName: 'SG-DYN-ONELA-RA-IDF_OUEST', listId: '1ac80c82-71d4-4c58-8bdc-0deaddb7f301', listName: '.RA IDF OUEST', listEmail: 'ra-idf-ouest@onela.com', ouihelpGroup: 'ONELA - SG-DYN-RA-IDF_OUEST' },
  { onelaGroupId: '9cd63138-3123-4993-94ba-1a534c0932f7', onelaGroupName: 'SG-DYN-ONELA-RA-NORD_NORMENDIE_EST', listId: '5101d791-dc26-46b1-9bf0-7c58dc9dcfcd', listName: '.RA NORD NORMANDIE EST', listEmail: 'ra-nord-normandie@onela.com', ouihelpGroup: 'ONELA - SG-DYN-RA-NORD_NORMANDIE_EST' },
  { onelaGroupId: '4cf34b79-5049-4727-8c94-4a2b3549cec1', onelaGroupName: 'SG-DYN-ONELA-RA-OUEST_SUD_OUEST', listId: 'f2501910-e5c7-454b-b213-997559b702b4', listName: '.RA OUEST SUD OUEST', listEmail: 'ra-ouest-sud-ouest@onela.com', ouihelpGroup: 'ONELA - SG-DYN-RA-OUEST_SUD_OUEST' },
  { onelaGroupId: '8908510c-33ee-4527-abd8-266ccc07df9e', onelaGroupName: 'SG-DYN-ONELA-RA-Rhône Alpes', listId: '43fb03b7-c09f-4aed-8b71-25b27650ee3f', listName: '.RA RHONE ALPES', listEmail: 'ra-rhone-alpes@onela.com', ouihelpGroup: 'ONELA - SG-DYN-RA-Rhône Alpes' },
  { onelaGroupId: '34081207-a6ed-4de2-a2db-1310429dd1a4', onelaGroupName: 'SG-DYN-ONELA-RA-SUD_EST', listId: '3f629100-dad4-433f-955e-4f85ecb1692b', listName: '.RA SUD EST', listEmail: 'ra-sud-est@onela.com', ouihelpGroup: 'ONELA - SG-DYN-RA-SUD_EST' },
  { onelaGroupId: '5dc39721-4437-4bdf-ae7c-9be8c56e587d', onelaGroupName: 'SG-DYN-ONELA-RESEAU-SUPPORT_RESEAU-SRR', listId: '9448356d-4a85-4ff5-8d0a-e72a1e06e75e', listName: '.ServiceRelaisResau', listEmail: 'astreinte@onela.com', ouihelpGroup: 'ONELA - SG-DYN-RESEAU-SUPPORT_RESEAU-SRR' },
  { onelaGroupId: 'f7dd27b7-15f8-4211-b2cf-951e7c2131b8', onelaGroupName: 'SG-DYN-ONELA-RH-SRH', listId: '0a249e56-6a45-409c-a26d-67718264191b', listName: '.Rhonela', listEmail: 'rhonela@onela.com', ouihelpGroup: 'ONELA - SG-DYN-RH-SRH' },
  { onelaGroupId: '22f79ef7-bc61-4efb-a352-23835222b9b9', onelaGroupName: 'SG-DYN-ONELA-RH-PAIE', listId: 'cc8885c0-4adc-4286-91af-26d314bc24a1', listName: '.Paie', listEmail: 'paie@onela.com', ouihelpGroup: 'ONELA - SG-DYN-RH-PAIE' },
  { onelaGroupId: '6395adb2-901c-42c2-87be-6beacbd24d55', onelaGroupName: 'SG-DYN-ONELA-RS-IDF_EST', listId: 'ce124a55-78ef-4089-ba69-a0a106591748', listName: '.RS IDF EST', listEmail: 'rs-idf-est@onela.com', ouihelpGroup: 'ONELA - SG-DYN-RS-IDF_EST' },
  { onelaGroupId: '64bd449a-6e58-456e-aaff-fa50cf430202', onelaGroupName: 'SG-DYN-ONELA-RS-IDF_OUEST', listId: '0d774b3a-25ca-4415-a37d-e5e2da09562b', listName: '.RS IDF OUEST', listEmail: 'rs-idf-ouest@onela.com', ouihelpGroup: 'ONELA - SG-DYN-RS-IDF_OUEST' },
  { onelaGroupId: '1142ae8a-ef1e-4fea-96f2-2ffa5a9b2c66', onelaGroupName: 'SG-DYN-ONELA-RS-NORD_NORMANDIE_EST', listId: '4c2dd131-f28f-40c6-9aa2-87db6c88c2ea', listName: '.RS NORD NORMANDIE EST', listEmail: 'rs-nord-normandie@onela.com', ouihelpGroup: 'ONELA - SG-DYN-RS-NORD_NORMANDIE_EST' },
  { onelaGroupId: 'c4530ae4-2926-4bc1-961f-f63136871fd2', onelaGroupName: 'SG-DYN-ONELA-RS-OUEST_SUD_OUEST', listId: '06af9966-25a6-42c3-9669-557fe9b16a91', listName: '.RS OUEST SUD OUEST', listEmail: 'rs-ouest-sud-ouest@onela.com', ouihelpGroup: 'ONELA - SG-DYN-RS-OUEST_SUD_OUEST' },
  { onelaGroupId: '1fd3a440-3b39-4030-bbea-74fa217d20e7', onelaGroupName: 'SG-DYN-ONELA-RS-Rhône Alpes', listId: '7f0a963a-62ec-4150-9c7c-0fbf58f5d59d', listName: '.RS RHONE ALPES', listEmail: 'rs-rhone-alpes@onela.com', ouihelpGroup: 'ONELA - SG-DYN-RS-Rhône Alpes' },
  { onelaGroupId: 'a38b9614-7bff-4267-8751-1d571b0d5ac8', onelaGroupName: 'SG-DYN-ONELA-RS-SUD_EST', listId: 'bd528baa-5427-4bd2-a9a9-3e94934a76a4', listName: '.RS SUD EST', listEmail: 'rs-sud-est@onela.com', ouihelpGroup: 'ONELA - SG-DYN-RS-SUD_EST' },
  { onelaGroupId: '86fd8a52-bab7-431f-b87c-702dfb1c132a', onelaGroupName: 'SG-DYN-ONELA-SIEGE', listId: 'e445fa1c-6411-4303-aed6-a11f3e0adcc8', listName: '.Siège', listEmail: 'siege@onela.com', ouihelpGroup: 'ONELA - SG-DYN-SIEGE' },
  { onelaGroupId: '04cc89f0-505d-42cf-9351-281b90f005c5', onelaGroupName: 'SG-DYN-ONELA-FINANCE-COMPTA', listId: '122e0771-f21d-4445-bcb1-acf45b0d8c41', listName: '.Comptabilite', listEmail: 'comptabilite@onela.com', ouihelpGroup: 'ONELA - SG-DYN-FINANCE-COMPTA' },
  // Listes sans groupe dynamique ONELA mais rattachées à un groupe Ouihelp (corresp.xlsx, feuille DL-ONELA)
  { onelaGroupId: null, onelaGroupName: null, listId: null, listName: '.Agences', listEmail: 'agences@onela.com', ouihelpGroup: 'ONELA - SG-DYN-AGENCES' },
  { onelaGroupId: null, onelaGroupName: null, listId: null, listName: '.Directeursregionaux', listEmail: 'directeursregionaux@onela.com', ouihelpGroup: 'ONELA - SG-DYN-RESEAU-DIRECTIONREGIONAL' },
]

/** Nom du groupe équivalent sur le tenant Ouihelp : `SG-DYN-ONELA-DSI` → `ONELA - SG-DYN-DSI`. */
export function ouihelpGroupName(onelaGroupName: string): string {
  const prefix = process.env['XIMI_GROUP_TARGET_PREFIX'] ?? 'ONELA - '
  const m = /^SG-DYN-ONELA-(.+)$/i.exec(onelaGroupName)
  return m?.[1] ? `${prefix}SG-DYN-${m[1]}` : onelaGroupName
}

/** Mapping d'une liste : par objet Entra, par Guid Exchange, puis par adresse. */
export function mappingFor(list: { id: string; entraId: string | null; addresses: string[] }): DynamicGroupMapping | null {
  const ids = [list.id, list.entraId].filter((x): x is string => !!x).map((x) => x.toLowerCase())
  return (
    DL_DYNAMIC_GROUPS.find((m) => !!m.listId && ids.includes(m.listId.toLowerCase())) ??
    DL_DYNAMIC_GROUPS.find((m) => list.addresses.includes(m.listEmail.toLowerCase())) ??
    null
  )
}
