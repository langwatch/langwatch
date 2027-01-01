/**
 * The words that name an identifier with no shape of its own, such as a passport or customer
 * number. Read by namedIds.ts. Sources: modules/data-privacy/process/WORD-LISTS-NOTICE.md
 */

/** What announces an identifier. Each is the source of a regular expression, any case. */
export const ID_NAMES: readonly string[] = [
  "(?=a)(?:" +
    "aadhaa?r(?:[ _-]?card)?|" +
    "accreditation[ _-]{0,2}(?:id(?:entifier|entification)?|numbers?|num|no\\.?|nr\\.?|code|" +
    "card|ref(?:erence)?|#)|" +
    "a(?:kten[ _-]{0,2}(?:zeichen|nummer|nr)|pprobations[ _-]{0,2}(?:nummer|nr\\.?))|" +
    "ausweis(?:[ _-]{0,2}(?:nummer|nr\\.?))?|" +
    "ap[óo]lice(?=[ _-]{0,2}(?:numbers?|numéro|n[úu]mero|n[°ºor]|num|#|id|is|es|est|è|é|" +
    "[:=|])))",
  "(?=b)(?:" +
    "(?:badge|bar)[ _-]{0,2}(?:id(?:entifier|entification)?|numbers?|num|no\\.?|nr\\.?|code|" +
    "card|ref(?:erence)?|#)|" +
    "beneficiary[ _-]{0,2}(?:id(?:entifier|entification)?|numbers?|num|no\\.?|nr\\.?|code|" +
    "card|ref(?:erence)?|#)|business[ _-]{0,2}licen[cs]e|" +
    "belasting[ _-]?(?:nummers?|nr\\.?|id|code|kenmerk)|btw[ _-]{0,2}(?:id|nummer|nr)|" +
    "big-?(?:nummer|nr\\.?|registratie)|bsn|burger[ _-]?service[ _-]?(?:nummer|nr\\.?)|" +
    "bilhete[ _-]{0,2}de[ _-]{0,2}identidade)",
  "(?=c)(?:" +
    "c(?:ustomer|ust|lient|ertificate|ertification|laim|redential)(?:[ _-]{0,2}licen[cs]e)" +
    "?[ _-]{0,2}(?:id(?:entifier|entification)?|numbers?|num|no\\.?|nr\\.?|code|card|" +
    "ref(?:erence)?|#)|car[ _-]{0,2}(?:registration|plate)|chassis(?:[ _-]?number)?|cnh|" +
    "cnpj|cpf|cuit|curp|certificaat[ _-]?(?:nummers?|nr\\.?|id|code|kenmerk)|" +
    "cliënt(?:en|dossier)?[ _-]{0,2}(?:nummers?|nr\\.?|id|code|kenmerk)|" +
    "c(?:laim|lient)[ _-]?(?:nummers?|nr\\.?|id|code|kenmerk)|" +
    "carta[ _-]{0,2}(?:d['’]?[ _-]{0,2}identità|de[ _-]{0,2}condução)|" +
    "carte[ _-]{0,2}(?:nationale[ _-]{0,2})?(?:d['’]?[ _-]{0,2}identité|vitale)|" +
    "cart(?:eira|ão)[ _-]{0,2}(?:nacional[ _-]{0,2})?d[eo][ _-]{0,2}(?:motorista|" +
    "habilitação|condução|identidade|cidadão|sus)|cartella[ _-]{0,2}clinica|" +
    "c[ée]dula(?:[ _-]{0,2}de[ _-]{0,2}(?:identidad|ciudadanía|identidade))?|" +
    "codice[ _-]{0,2}fiscale|" +
    "carn[eé]t?[ _-]{0,2}de[ _-]{0,2}(?:conducir|manejo|conducción)|chasis|chassi|" +
    "case[ _-]{0,2}(?:numbers?|num|no\\.?|nr\\.?|ref(?:erence)?|#)|" +
    "contract[ _-]{0,2}(?:nummers?|numbers?|no\\.?|nr\\.?|kenmerk))",
  "(?=d)(?:" +
    "dental[ _-]{0,2}(?:insurance|plan)(?=[ _-]{0,2}(?:numbers?|num|no|nr|#|id|[:=|]))|" +
    "d(?:river'?s?|riving)[ _-]{0,2}licen[cs]e|" +
    "docket[ _-]{0,2}(?:id(?:entifier|entification)?|numbers?|num|no\\.?|nr\\.?|code|card|" +
    "ref(?:erence)?|#)|debiteur(?:en)?[ _-]{0,2}(?:nummers?|nr\\.?|id|code|kenmerk)|" +
    "dossier(?:[ _-]{0,2}(?:nummers?|nr\\.?|id|code|kenmerk)|[ _-]{0,2}(?:médical|" +
    "(?:de[ _-]{0,2})?patient))|debitoren[ _-]{0,2}(?:nummers?|nr\\.?|id|code|kenmerk)|dni|" +
    "documento[ _-]{0,2}(?:nacional[ _-]{0,2})?d(?:e|['’])[ _-]{0,2}identi(?:dad|dade|tà|" +
    "ficación|ficação))",
  "(?=e)(?:" +
    "ein(?=[ _-]{0,2}(?:numbers?|num|no|nr|#|id|[:=|]))|" +
    "employee[ _-]{0,2}(?:id(?:entifier|entification)?|numbers?|num|no\\.?|nr\\.?|code|card|" +
    "ref(?:erence)?|#)|expediente[ _-]{0,2}médico)",
  "(?=f)(?:" +
    "file[ _-]{0,2}(?:number|no\\.?|nr\\.?|#)|fiscaal[ _-]{0,2}(?:nummer|nr\\.?)|" +
    "f(?:all|ahrer(?:laubnis)?)[ _-]{0,2}(?:nummer|nr\\.?)|" +
    "fahrzeug-?ident(?:ifizierungs|ifikations|)-?(?:nummer|nr\\.?)|" +
    "fahrgestell[ _-]{0,2}(?:nummer|nr\\.?)|f[üu]e?hrerschein(?:[ _-]{0,2}(?:nummer|nr\\.?))?)",
  "(?=g)(?:" + "government[ _-]{0,2}id)",
  "(?=h)(?:" +
    "health[ _-]{0,2}(?:insurance|plan|care|coverage)(?:[ _-]{0,2}(?:policy|member|" +
    "beneficiary|card|plan|subscriber)|(?=[ _-]{0,2}(?:numbers?|num|no|nr|#|id|[:=|])))|" +
    "hicn|historia[ _-]{0,2}clínica)",
  "(?=i)(?:" +
    "identity[ _-]{0,2}card|id[ _-]{0,2}card|identification[ _-]{0,2}card|" +
    "insur(?:ance|ed)(?:[ _-]{0,2}(?:policy|claim|member))?[ _-]{0,2}(?:id(?:entifier|" +
    "entification)?|numbers?|num|no\\.?|nr\\.?|code|card|ref(?:erence)?|#)|itin|" +
    "identiteits(?:kaart|bewijs|document)(?:[ _-]?nummer)?|id-?(?:kaart|bewijs)|" +
    "inschrijf[ _-]?nummer|identifikations[ _-]{0,2}(?:nummer|nr\\.?)|immatriculation|" +
    "identificación[ _-]{0,2}(?:fiscal|tributaria))",
  "(?=k)(?:" +
    "kenteken(?:[ _-]?(?:plaat|nummer))?|" +
    "klant(?:en)?[ _-]{0,2}(?:nummers?|nr\\.?|id|code|kenmerk)|(?:kfz-?)?kennzeichen|" +
    "kranken(?:versicherungs|versicherten|kassen)[ _-]{0,2}(?:nummer|nr\\.?|karte)|" +
    "kunden?[ _-]{0,2}(?:(?:nummers?|nr\\.?|id|code|kenmerk)|konto))",
  "(?=l)(?:" +
    "licen[cs]e[ _-]{0,2}plates?|" +
    "licen[cs]e[ _-]{0,2}(?:id(?:entifier|entification)?|numbers?|num|no\\.?|nr\\.?|code|" +
    "card|ref(?:erence)?|#)|leerling[ _-]{0,2}(?:nummers?|nr\\.?|id|code|kenmerk)|" +
    "legitimatie(?:bewijs|kaart|[ _-]?nummer)|" +
    "licentie[ _-]{0,2}(?:nummers?|nr\\.?|id|code|kenmerk)|" +
    "lid(?:maatschaps)?[ _-]{0,2}(?:nummers?|nr\\.?|id|code|kenmerk)|" +
    "leden[ _-]{0,2}(?:nummers?|nr\\.?|id|code|kenmerk)|" +
    "lizenz[ _-]{0,2}(?:nummers?|nr\\.?|id|code|kenmerk)|" +
    "licencia[ _-]{0,2}de[ _-]{0,2}(?:conducir|manejo|conducción)|" +
    "licencia[ _-]{0,2}(?:profesional))",
  "(?=m)(?:" +
    "m(?:ember(?:ship)?|atter)[ _-]{0,2}(?:id(?:entifier|entification)?|numbers?|num|no\\.?|" +
    "nr\\.?|code|card|ref(?:erence)?|#)|mbi|mrn|" +
    "medical[ _-]{0,2}(?:insurance|record|file|chart|licen[cs]e)|" +
    "medi(?:care|caid)(?:[ _-]{0,2}beneficiary)?|" +
    "medewerkers?[ _-]{0,2}(?:nummers?|nr\\.?|id|code|kenmerk)|" +
    "mandanten[ _-]{0,2}(?:nummers?|nr\\.?|id|code|kenmerk)|" +
    "matrikel[ _-]{0,2}(?:nummer|nr\\.?)|" +
    "mitarbeiter[ _-]{0,2}(?:nummers?|nr\\.?|id|code|kenmerk)|" +
    "mitglieds?[ _-]{0,2}(?:nummers?|nr\\.?|id|code|kenmerk)|" +
    "matr(?:ícula|icola|icule)(?=[ _-]{0,2}(?:numbers?|numéro|n[úu]mero|n[°ºor]|num|#|id|" +
    "is|es|est|è|é|[:=|])))",
  "(?=n)(?:" +
    "national[ _-]{0,2}(?:id(?:entity|entification)?(?:[ _-]{0,2}card)?|insurance)|nhs|" +
    "nino|npi|nif|nie(?=[ _-]{0,2}(?:numbers?|num|no|nr|#|id|[:=|]))|" +
    "nursing[ _-]{0,2}licen[cs]e|number[ _-]?plates?|nummernschild|" +
    "numéro[ _-]{0,2}(?:fiscal|d['’]identification[ _-]{0,2}fiscale))",
  "(?=p)(?:" +
    "p(?:atient|ayroll|ermit|ersonnel|olicy|olicy[ _-]?holder|late)[ _-]{0,2}" +
    "(?:id(?:entifier|entification)?|numbers?|num|no\\.?|nr\\.?|code|card|ref(?:erence)?|#)|" +
    "passport(?:[ _-]{0,2}(?:card|book))?|professional[ _-]{0,2}(?:licen[cs]e|certificate)|" +
    "paspoort(?:[ _-]?nummer)?|" +
    "patiënt(?:en|dossier)?[ _-]{0,2}(?:nummers?|nr\\.?|id|code|kenmerk)|" +
    "patient(?:en|dossier)?[ _-]{0,2}(?:nummers?|nr\\.?|id|code|kenmerk)|" +
    "personeels?[ _-]{0,2}(?:nummers?|nr\\.?|id|code|kenmerk)|" +
    "polis[ _-]{0,2}(?:nummers?|nr\\.?|id|code|kenmerk)|" +
    "personalausweis(?:[ _-]{0,2}(?:nummer|nr\\.?))?|personal[ _-]{0,2}(?:nummer|nr\\.?)|" +
    "policen?[ _-]{0,2}(?:nummer|nr\\.?)|pass[ _-]{0,2}(?:nummer|nr\\.?)|" +
    "permiso[ _-]{0,2}de[ _-]{0,2}(?:conducir|manejo|conducción)|p\\.?[ _-]{0,2}iva|" +
    "partita[ _-]{0,2}iva|pasaporte|passaport[eo]|passeport|" +
    "patente(?:[ _-]{0,2}di[ _-]{0,2}guida)?(?=[ _-]{0,2}(?:numbers?|numéro|n[úu]mero|" +
    "n[°ºor]|num|#|id|is|es|est|è|é|[:=|]))|permis[ _-]{0,2}de[ _-]{0,2}conduire|" +
    "pi[èe]ce[ _-]{0,2}d['’][ _-]{0,2}identité|" +
    "placas?(?=[ _-]{0,2}(?:numbers?|numéro|n[úu]mero|n[°ºor]|num|#|id|is|es|est|è|é|[:=|])" +
    ")|plaque[ _-]{0,2}d['’][ _-]{0,2}immatriculation|" +
    "p[óo]li(?:za|zza)(?=[ _-]{0,2}(?:numbers?|numéro|n[úu]mero|n[°ºor]|num|#|id|is|es|est|" +
    "è|é|[:=|]))|prontuário(?:[ _-]{0,2}médico)?)",
  "(?=r)(?:" +
    "registration[ _-]{0,2}(?:number|no\\.?|nr\\.?|plates?|#)|" +
    "resident[ _-]{0,2}(?:id(?:entifier|entification)?|numbers?|num|no\\.?|nr\\.?|code|card|" +
    "ref(?:erence)?|#)|rfc|registratie[ _-]{0,2}(?:nummers?|nr\\.?|id|code|kenmerk)|" +
    "relatie[ _-]{0,2}(?:nummers?|nr\\.?|id|code|kenmerk)|rijbewijs(?:[ _-]?nummer)?|" +
    "reisepass[ _-]{0,2}(?:nummer|nr\\.?)|reisepass|" +
    "rentenversicherungs[ _-]{0,2}(?:nummer|nr\\.?))",
  "(?=s)(?:" +
    "social[ _-]{0,2}(?:security|insurance)(?=[ _-]{0,2}(?:numbers?|numéro|n[úu]mero|" +
    "n[°ºor]|num|#|id|is|es|est|è|é|[:=|]))|ssn|" +
    "st(?:aff|udent)[ _-]{0,2}(?:id(?:entifier|entification)?|numbers?|num|no\\.?|nr\\.?|" +
    "code|card|ref(?:erence)?|#)|state[ _-]{0,2}licen[cs]e|" +
    "subscriber[ _-]{0,2}(?:id(?:entifier|entification)?|numbers?|num|no\\.?|nr\\.?|code|" +
    "card|ref(?:erence)?|#)|" +
    "schade(?:claim|dossier|melding)?[ _-]{0,2}(?:nummers?|nr\\.?|id|code|kenmerk)|" +
    "sofi-?(?:nummer|nr\\.?)|student(?:en)?[ _-]{0,2}(?:nummers?|nr\\.?|id|code|kenmerk)|" +
    "schadens?(?:fall)?[ _-]{0,2}(?:nummer|nr\\.?)|" +
    "sozial(?:versicherungs|versicherung)?[ _-]{0,2}(?:nummer|nr\\.?)|" +
    "steuer[ _-]{0,2}(?:identifikations|ident|id)?[ _-]{0,2}(?:nummer|nr\\.?|id)|" +
    "sv-?(?:nummer|nr\\.?)|" +
    "(?:segur(?:idad|ança|o)|sicurezza|sécurité)[ _-]{0,2}sociale?(?=[ _-]{0,2}(?:numbers?|" +
    "numéro|n[úu]mero|n[°ºor]|num|#|id|is|es|est|è|é|[:=|])))",
  "(?=t)(?:" +
    "tax(?:payer)?[ _-]{0,2}(?:id(?:entification|entifier)?|reference|file|number|no\\.?)|" +
    "tin(?=[ _-]{0,2}(?:numbers?|num|no|nr|#|id|[:=|]))|" +
    "teaching[ _-]{0,2}(?:licen[cs]e|certificate)|" +
    "targa(?=[ _-]{0,2}(?:numbers?|numéro|n[úu]mero|n[°ºor]|num|#|id|is|es|est|è|é|[:=|]))|" +
    "tarjeta[ _-]{0,2}sanitaria|tessera[ _-]{0,2}sanitaria|telaio)",
  "(?=u)(?:" + "umsatzsteuer[ _-]{0,2}(?:id|nummer|nr))",
  "(?=v)(?:" +
    "v(?:at|oter)[ _-]{0,2}(?:id(?:entifier|entification)?|numbers?|num|no\\.?|nr\\.?|code|" +
    "card|ref(?:erence)?|#)|" +
    "vehicle[ _-]{0,2}(?:registration|identification|identifier|plate)|vin|" +
    "vergunnings?[ _-]{0,2}(?:nummers?|nr\\.?|id|code|kenmerk)|" +
    "verzeker(?:ings|den|de)[ _-]{0,2}(?:nummers?|nr\\.?|id|code|kenmerk)|" +
    "versicher(?:ungs|ten|tennummern)(?:schein)?[ _-]{0,2}(?:nummer|nr\\.?)|" +
    "vertrags[ _-]{0,2}(?:nummer|nr\\.?)|vorgangs[ _-]{0,2}(?:nummer|nr\\.?))",
  "(?=w)(?:" +
    "worker[ _-]{0,2}(?:id(?:entifier|entification)?|numbers?|num|no\\.?|nr\\.?|code|card|" +
    "ref(?:erence)?|#)|werknemers?[ _-]{0,2}(?:nummers?|nr\\.?|id|code|kenmerk))",
  "(?=z)(?:" +
    "zaaks?[ _-]{0,2}(?:nummers?|nr\\.?|id|code|kenmerk)|" +
    "ziektekosten(?:verzekering)?(?:s?[ _-]{0,2}(?:nummers?|nr\\.?|id|code|kenmerk))?|" +
    "zorg(?:verzekering|polis|verzekerden)?s?[ _-]{0,2}(?:nummers?|nr\\.?|id|code|kenmerk)|" +
    "zorg[ _-]?verzekering|zertifikats?[ _-]{0,2}(?:nummer|nr\\.?)|" +
    "zulassungs[ _-]{0,2}(?:nummer|nr\\.?))",
  "(?=[nirc])(?:" +
    "(?:n(?:úmero|umero|uméro|[°ºo])|id|identifiant|r[ée]f(?:érence)?|c[óo]d(?:igo|ice|e))" +
    "\\.?[ _-]{0,2}(?:de[ _-]{0,2}la[ _-]{0,2}|de[ _-]{0,2}l['’]|del(?:la|l['’])?[ _-]{0,2}|" +
    "d[aeiou][ _-]{0,2}|d['’])?(?:adh[ée]rent|afiliad[oa]|ap[óo]lice|asegurad[oa]|" +
    "assicurat[oa]|assuré|caso|c[ée]dula|certifica(?:do|to|t)|cliente?|contrat[ot]?|" +
    "contribuinte|contribuyente|dipendente|dni|dossier|employée?|emplead[oa]|étudiant|" +
    "expediente|funcionári[oa]|identi(?:dad|dade|tà|té|ficación|ficação)|immatriculation|" +
    "licen(?:ce|cia|ça|za)(?:[ _-]{0,2}de[ _-]{0,2}(?:conduc?[içc][a-zãó]{1,5}|conducir|" +
    "manejo))?|matr[íi]c(?:ula|ola)|membro|miembro|paciente|paziente|pasaporte|" +
    "passaport[eo]|passeport|patente(?:[ _-]{0,2}di[ _-]{0,2}guida)?|patient|permi(?:s|so)" +
    "(?:[ _-]{0,2}de[ _-]{0,2}condu[a-z]{2,4})?|pièce[ _-]{0,2}d['’][ _-]{0,2}identité|" +
    "plaque|police|p[óo]li(?:za|zza)|polizza|pratica|processo|reclamación|reclamo|salarié|" +
    "sécurité[ _-]{0,2}sociale|segur(?:ad[oa]|idad[ _-]{0,2}social|o[ _-]{0,2}social|" +
    "ança[ _-]{0,2}social)|sicurezza[ _-]{0,2}sociale|sinist(?:re|ro)|siniestro|s[óo]cio|" +
    "sociét?aire|tessera|trabajador|utente))",
  "(?=[अ-ह])(?:" +
    "(?:पासपोर्ट|पहचान[ _-]{0,2}(?:पत्र|संख्या)|आधार(?:[ _-]{0,2}कार्ड)?|पैन(?:[ _-]{0,2}" +
    "कार्ड)?|ड्राइविंग[ _-]{0,2}लाइसेंस|सामाजिक[ _-]{0,2}सुरक्षा|कर[ _-]{0,2}(?:पहचान|" +
    "संख्या)|स्वास्थ्य[ _-]{0,2}बीमा|वाहन[ _-]{0,2}(?:संख्या|नंबर)))",
  "(?=[अ-ह])(?:" + "(?:ग्राहक|कर्मचारी|मरीज़?|रोगी|सदस्य|पॉलिसी|दावा)[ _-]{0,2}(?:संख्या|नंबर|आईडी))",
  "(?=[అ-హ])(?:" +
    "(?:పాస్‌?పోర్ట్|గుర్తింపు[ _-]{0,2}కార్డు|ఆధార్(?:[ _-]{0,2}కార్డు)?|పాన్[ _-]{0,2}" +
    "కార్డు|డ్రైవింగ్[ _-]{0,2}లైసెన్స్|సామాజిక[ _-]{0,2}భద్రతా?|పన్ను[ _-]{0,2}" +
    "(?:గుర్తింపు|సంఖ్య)|ఆరోగ్య[ _-]{0,2}బీమా|వాహన[ _-]{0,2}(?:సంఖ్య|నంబర్)))",
  "(?=[అ-హ])(?:" + "(?:కస్టమర్|ఉద్యోగి|రోగి|సభ్య|పాలసీ|క్లెయిమ్)[ _-]{0,2}(?:సంఖ్య|నంబర్|ఐడి))",
];

/** Words that may stand between the name and the identifier, such as "is", with no space inside. */
export const LINK_WORDS: readonly string[] = (
  "is was are be being reads equals as of the my your his her their our ending such " +
  "associated assigned provided to number numbers num no\\.? nos nr\\.? nrs id ids identifier " +
  "identification code codes ref reference card policy value current new het deze dit nummer " +
  "kenmerk luidt met ist lautet mit die hat est le la numéro numero es el número con y è il e " +
  "é o com hai है संख्या नंबर आईडी नाम का की ఉంది సంఖ్య నంబర్ ఐడి , account transaction"
).split(" ");

/** What announces a SWIFT or BIC code. */
export const BANK_CODE_NAMES: readonly string[] = [
  "(?:swift|bic)(?:[ _-]{0,2}(?:[/&]|or|of|oder|ou|o|and)[ _-]{0,2}(?:swift|bic))" +
    "?(?:[ _-]{0,2}(?:code|codes|number|nummer|no|id|address|bank|identifier|código|codice)" +
    ")?",
  "bank[ _-]{0,2}identifier[ _-]{0,2}code",
  "código[ _-]{0,2}(?:swift|bic)",
  "code[ _-]{0,2}(?:swift|bic)",
  "codice[ _-]{0,2}(?:swift|bic)",
];

/** What names a Dutch citizen service number; it may stand anywhere near the number. */
export const CITIZEN_NUMBER_NAMES: readonly string[] = [
  "burger[ _-]{0,2}service[ _-]{0,2}(?:nummer|nr|no)s?",
  "bsn(?:-?(?:nummer|nr))?",
  "sofi-?(?:nummer|nr)",
  "sociaal-?fiscaal[ _-]{0,2}nummer",
  "citizen[ _-]{0,2}service[ _-]{0,2}number",
  "(?:dutch|nederlands)[ _-]{0,2}(?:social[ _-]{0,2}security|citizen|burger)[ _-]{0,2}" +
    "(?:number|nummer)",
];
