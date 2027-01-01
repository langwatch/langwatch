/**
 * Made-up letters, mails and chats. A person stands between ‹ and ›, what the named set
 * must read stands in `by`. All people, firms, addresses and numbers are invented.
 */
export type MadeUpLetter = Readonly<{
  language: string;
  by: "sign_off" | "mail_header" | "greeting";
  text: string;
}>;

export const MADE_UP_LETTERS: readonly MadeUpLetter[] = [
  { language: "en", by: "greeting", text: "Dear Ms ‹Tamsin Okafor›,\n\nYour parcel has left." },
  { language: "en", by: "greeting", text: "hi ‹bram›,\nany news on the fence?" },
  {
    language: "en",
    by: "greeting",
    text: "Good morning Dr. ‹Pellworth›, the slot at nine is free.",
  },
  { language: "en", by: "greeting", text: "[09:41] ‹Orla Finch›: I will ring them back." },
  {
    language: "en",
    by: "sign_off",
    text:
      "We will be in touch.\n\nKind regards,\n\n‹Rosalind Mbeki›\nClaims desk\n+44 20 " +
      "7946 0011",
  },
  { language: "en", by: "sign_off", text: "See you on Friday.\n\nCheers,\n‹Wim›" },
  { language: "en", by: "sign_off", text: "I hope this helps. Best, ‹Ottoline›" },
  {
    language: "en",
    by: "sign_off",
    text: "Sent the forms.\n\nThanks and regards\n‹Desmond Achterberg›",
  },
  {
    language: "en",
    by: "sign_off",
    text: "The tenant signs here:\n\n____________________\n‹Lorna Bickerstaff›",
  },
  {
    language: "en",
    by: "mail_header",
    text: "From: ‹Hettie Marsh› <h.marsh@example.org>\nTo: ‹Piet Zomer›\nSubject: keys\n\nHello",
  },
  {
    language: "en",
    by: "mail_header",
    text:
      "Fine.\n\n> On Tue, 4 Mar 2025 at 10:12, ‹Colm Garrity› <colm@example.org> wrote:\n" +
      "> Is it?",
  },
  {
    language: "en",
    by: "mail_header",
    text:
      "-----Original Message-----\n*From:* ‹Edda Lindqvist›\n*Sent:* Monday\n*Cc:* ‹Jory " +
      "Pask›\n",
  },
  {
    language: "nl",
    by: "greeting",
    text: "Geachte mevrouw ‹Van der Kwast›,\n\nUw aanvraag is binnen.",
  },
  { language: "nl", by: "greeting", text: "Beste ‹Joost›,\n\nBedankt voor je bericht." },
  { language: "nl", by: "greeting", text: "Hoi ‹Fenna de Graaff›! Lukt donderdag?" },
  {
    language: "nl",
    by: "sign_off",
    text:
      "Wij horen graag van u.\n\nMet vriendelijke groet,\n\n‹Sietske Hoekema›\nAfdeling " +
      "Schade\n",
  },
  { language: "nl", by: "sign_off", text: "Tot morgen.\n\nGroetjes,\n‹Lieke›" },
  { language: "nl", by: "sign_off", text: "Hoogachtend,\n\n\nmr. ‹T.J. van Ommeren›\nadvocaat" },
  {
    language: "nl",
    by: "mail_header",
    text:
      "Van: ‹Gerben Wouda›\nVerzonden: maandag 3 maart 2025\nAan: ‹Ilse Mertens›\nOn" +
      "derwerp: dossier\n",
  },
  {
    language: "nl",
    by: "mail_header",
    text: "Op di 4 mrt. 2025 om 09:20 schreef ‹Maaike Tuinstra› <maaike@example.nl>:\n> Prima.",
  },
  {
    language: "de",
    by: "greeting",
    text: "Sehr geehrte Frau ‹Oberhuber›,\n\nvielen Dank für Ihr Schreiben.",
  },
  { language: "de", by: "greeting", text: "Hallo ‹Anneliese›, passt es am Montag?" },
  { language: "de", by: "greeting", text: "Lieber Herr Dr. ‹Wittkamp›,\nanbei die Unterlagen." },
  {
    language: "de",
    by: "sign_off",
    text:
      "Für Fragen stehe ich bereit.\n\nMit freundlichen Grüßen\n\n‹Traudel Eisenbach›\n" +
      "Kundendienst",
  },
  { language: "de", by: "sign_off", text: "Bis bald!\n\nLG\n‹Korbinian›" },
  {
    language: "de",
    by: "mail_header",
    text:
      "Von: ‹Leopold Raschke›\nGesendet: Dienstag, 4. März 2025\nAn: ‹Ulrike " +
      "Sommerfeld›\nBetreff: Termin\n",
  },
  {
    language: "de",
    by: "mail_header",
    text: "Am 04.03.2025 um 09:20 schrieb ‹Gudrun Pfaff› <gudrun@example.de>:\n> Gern.",
  },
  {
    language: "fr",
    by: "greeting",
    text: "Bonjour Madame ‹Delacourte›,\n\nVotre dossier est complet.",
  },
  { language: "fr", by: "greeting", text: "Cher ‹Thibaud›,\nmerci pour ton mot." },
  {
    language: "fr",
    by: "sign_off",
    text: "Dans l'attente de votre retour.\n\nCordialement,\n‹Solène Garrigou›\nService sinistres",
  },
  { language: "fr", by: "sign_off", text: "À demain.\n\nBien à vous,\n\n‹Firmin Le Goff›" },
  {
    language: "fr",
    by: "mail_header",
    text:
      "De : ‹Apolline Verdier›\nEnvoyé : mardi 4 mars 2025\nÀ : ‹Gaspard Lenoir›\nObjet " +
      ": rendez-vous\n",
  },
  {
    language: "fr",
    by: "mail_header",
    text: "Le mar. 4 mars 2025 à 09:20, ‹Ludivine Astier› <l.astier@example.fr> a écrit :\n> Oui.",
  },
  {
    language: "es",
    by: "greeting",
    text: "Estimada señora ‹Urrutia›:\n\nHemos recibido su carta.",
  },
  { language: "es", by: "greeting", text: "Hola ‹Nerea›, ¿puedes llamarme?" },
  {
    language: "es",
    by: "sign_off",
    text:
      "Quedo a su disposición.\n\nAtentamente,\n\n‹Iker Zubizarreta›\nDepartamento de " +
      "reclamaciones",
  },
  { language: "es", by: "sign_off", text: "Nos vemos.\n\nUn saludo,\n‹Maite Echeverría›" },
  {
    language: "es",
    by: "mail_header",
    text:
      "De: ‹Rocío Balaguer›\nEnviado: martes, 4 de marzo de 2025\nPara: ‹Amancio Roldán" +
      "›\nAsunto: póliza\n",
  },
  {
    language: "es",
    by: "mail_header",
    text: "El mar, 4 mar 2025 a las 9:20, ‹Leire Uriarte› (<leire@example.es>) escribió:\n> Vale.",
  },
  {
    language: "it",
    by: "greeting",
    text: "Gentile dott.ssa ‹Bevilacqua›,\n\nle scrivo per la polizza.",
  },
  { language: "it", by: "greeting", text: "Ciao ‹Ginevra›, ci sentiamo dopo?" },
  {
    language: "it",
    by: "sign_off",
    text: "Resto a disposizione.\n\nCordiali saluti,\n\n‹Ruggero Malaspina›\nUfficio sinistri",
  },
  {
    language: "it",
    by: "mail_header",
    text:
      "Da: ‹Fiorella Zanetti›\nInviato: martedì 4 marzo 2025\nA: ‹Ubaldo Ferrero›\n" +
      "Oggetto: contratto\n",
  },
  {
    language: "it",
    by: "mail_header",
    text:
      "Il giorno mar 4 mar 2025 alle 09:20 ‹Ornella Pace› <o.pace@example.it> ha " +
      "scritto:\n> Va bene.",
  },
  {
    language: "pt",
    by: "greeting",
    text: "Prezado senhor ‹Quintanilha›,\n\nrecebemos o seu pedido.",
  },
  { language: "pt", by: "greeting", text: "Olá ‹Iara›, tudo bem?" },
  {
    language: "pt",
    by: "sign_off",
    text: "Fico à disposição.\n\nAtenciosamente,\n\n‹Joaquim Saldanha›\nSetor de sinistros",
  },
  { language: "pt", by: "sign_off", text: "Até logo.\n\nAbraços,\n‹Benedita›" },
  {
    language: "pt",
    by: "mail_header",
    text:
      "De: ‹Tomé Vasconcelos›\nEnviado: terça-feira, 4 de março de 2025\nPara: ‹Luzia " +
      "Prates›\nAssunto: apólice\n",
  },
  {
    language: "pt",
    by: "mail_header",
    text:
      "Em ter., 4 de mar. de 2025 às 09:20, ‹Zilda Peixoto› <zilda@example.br> " +
      "escreveu:\n> Sim.",
  },
  { language: "da", by: "sign_off", text: "Vi ses.\n\nMed venlig hilsen\n‹Bodil Krogsgaard›" },
  {
    language: "sv",
    by: "sign_off",
    text: "Tack för hjälpen.\n\nMed vänliga hälsningar\n‹Tyra Ekdahl›",
  },
  {
    language: "pl",
    by: "sign_off",
    text: "Czekam na odpowiedź.\n\nZ poważaniem,\n‹Bogumiła Wrona›",
  },
  { language: "ru", by: "greeting", text: "Здравствуйте, ‹Зинаида›! Ваш заказ готов." },
];

/** Letters and mails that name no person: hardly anything of them may be read. */
export const LETTERS_WITHOUT_A_PERSON: readonly string[] = [
  "Dear Customer,\n\nyour invoice is ready in the portal and can be paid by card or by bank " +
    "transfer.",
  "Hi all, the build is green again and the release goes out at four.",
  "To: do before Friday\nfix the pump, water the plants, order new filters for the kitchen",
  "Beste klant, uw pakket is onderweg en komt morgen tussen negen en twaalf uur aan.",
  "Sehr geehrte Damen und Herren, die Rechnung liegt im Portal und ist bis Ende Mai fällig.",
  "A: yes, it can be paid later\nQ: and what does that cost per month?",
];
