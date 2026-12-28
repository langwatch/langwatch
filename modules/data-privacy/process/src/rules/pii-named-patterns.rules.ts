/**
 * Where in a text a person is likely to be named, as six named sets of expressions, each with
 * how much is read around a match. Written for plain text, bounded for the JavaScript engine.
 */

/** What is read around a match, in characters or in lines. */
export type PatternReach = Readonly<{
  unit: "characters" | "lines";
  before: number;
  after: number;
}>;

type ReachingPattern = PatternReach & Readonly<{ expression: RegExp }>;

/** Words that often stand with a capital in texts, letters and forms and are no names. */
const ORDINARY = `
  elke carolina ella domingo julio mia anders ed
  a an the this that these those my your his her its our their who whom whose which what when where
  why how and or nor but if then else than so because although though while whereas since until
  unless as at by for from in into of off on onto out over per to toward towards under up upon via
  with within without about above across after against along among around before behind below
  beneath beside besides between beyond despite down during except inside like near outside past
  through throughout i we you he she it they me us him them myself yourself there here now not no
  yes any all both each every either neither some such other another many much more most several few
  less least only own same very too also just even still already yet again once twice am is are was
  were be been being have has had having do does did done can could shall should would might must
  cannot don't doesn't didn't can't won't isn't aren't wasn't let i'm i've i'd i'll we're we've
  we'll you're you've you'll they're please thanks thank however therefore moreover furthermore
  additionally instead otherwise meanwhile finally firstly secondly thirdly lastly overall perhaps
  maybe sometimes often always never usually currently recently previously unfortunately fortunately
  regarding concerning following based given according due including include includes hello hi hey
  dear sincerely regards cheers greetings welcome congratulations sorry ok okay well sure right
  today tomorrow yesterday tonight later soon first second third fourth fifth next last previous new
  old
  name names surname forename initials full middle maiden family date dates time times birth death
  age gender sex number numbers id ids identifier identifiers identification code codes key keys
  type types kind class category categories status state statement statements county country city
  town district region province zip postal postcode address addresses street road avenue boulevard
  blvd ave rd dr ln ct cir pkwy hwy highway apt suite floor building room unit block phone phones
  telephone mobile cell fax email emails e-mail mail website url link links contact contacts
  contacting information info detail details description descriptions notes note comment comments
  remark remarks summary overview introduction background conclusion conclusions abstract section
  sections part parts chapter pages figure table appendix item items list lists title titles subject
  subjects topic topics form forms field record records file files document documents documentation
  report reports reporting letter letters certificate certificates certification license licence
  licenses permit passport visa plate vehicle vehicles car cars driver drivers automobile automotive
  truck tire brake odometer signature signatures signed signer sign seal stamp witness witnesses
  notary affidavit affiant sworn oath declaration consent agreement agreements contract contracts
  clause clauses term terms condition conditions party parties provision provisions amendment
  amendments policy policies policyholder policyholders insured insurer insurance claim claims
  claimant claimants coverage premium premiums deductible beneficiary beneficiaries benefit benefits
  plan plans planning enrollment enrolment eligibility underwriting underwriter adjuster liability
  casualty loss losses damage damages accident incident incidents injury injuries emergency
  emergencies evacuation safety security social account accounts accounting bank banking routing
  iban bic balance balances transaction transactions payment payments payer payee pay paid debit
  credit card cards cardholder cvv pin loan loans lender borrower borrowing mortgage collateral
  interest rate rates fee fees cost costs amount amounts total totals sum subtotal tax taxes income
  wages salary salaries compensation expense expenses expenditure budget revenue profit sales sale
  purchase purchases purchaser buyer seller vendor vendors supplier suppliers prices pricing quote
  quotation invoice invoices receipt receipts order orders delivery shipping shipment return returns
  refund warranty discount deposit deposits withdrawal withdrawals transfer transfers currency money
  funds funding fund investment investments investor investors portfolio asset assets equity
  equities securities stock stocks bonds dividend capital wealth finance financial financing fiscal
  economic economy economics market markets marketing campaign campaigns advertising advertisement
  ad ads audience audiences brand brands customer customers client clients consumer consumers user
  users username password login member members membership subscriber subscribers subscription
  visitor guest guests patient patients physician physicians doctor doctors nurse nurses hospital
  hospitals clinic clinics medical medicine medication medications medicare medicaid prescription
  prescriptions pharmacy diagnosis diagnostic treatment treatments therapy therapies therapist
  symptom symptoms disease diseases disability disabilities health healthcare care caregiver
  wellness fitness exercise exercises workout workouts gym cardio strength weight height heart blood
  pressure pulse body muscle nutrition nutritional nutrient diet dietary meal meals food foods
  calories caloric calorie protein cholesterol hydration allergy allergies vaccination vaccine
  immunization surgery surgical laboratory lab screening biometric biometrics vital vitals employee
  employees employer employers employment job jobs work working worker workers workplace workforce
  occupation occupations profession professional professionals position positions role roles
  department departments division office offices officer officers manager managers management
  supervisor director directors executive executives assistant assistants administrator
  administration administrative coordinator specialist technician engineer engineers engineering
  analyst analysts consultant consultants consulting representative representatives agent agents
  broker brokerage trainer trainers instructor teacher teachers student students learner participant
  participants applicant applicants candidate candidates author authors editor reviewer reviewers
  auditor inspector owner owners ownership tenant tenants landlord guardian dependent dependents
  spouse sibling parent parents child children voter voters donor donors recipient recipients sender
  requester requestor respondent petitioner plaintiff defendant provider providers prescriber
  operator holder holders responsible human resources resource recruitment recruiting recruiter
  interview interviews interviewer resume cover letterhead education educational school schools
  university universities college institute institutes institution institutional academy degree
  diploma transcript course courses curriculum classroom lesson lessons lecture seminar workshop
  workshops training trainings learning study studies research researcher researchers methodology
  methods method analysis analyses analytics analytical data dataset datasets database databases
  statistics statistical metric metrics measure measures measurement measurements indicator
  indicators index survey surveys questionnaire question questions answer answers response responses
  feedback review reviews rating ratings score scores result results finding findings outcome
  outcomes evaluation evaluations assessment assessments test tests testing exam exams examination
  experiment experiments hypothesis theory theorem proof definition example examples sample samples
  evidence reference references bibliography literature article articles journal journals
  publication publications book books newsletter news press media magazine blog posts video videos
  audio image images photo photos picture pictures screenshot content contents context message
  messages messaging chat conversation call calls meeting meetings event events conference session
  sessions agenda schedule schedules scheduled scheduling calendar appointment appointments
  reservation reservations booking bookings trip travel traveler flight hotel vacation tour ticket
  tickets venue program programme programs project projects task tasks activity activities action
  actions step steps process processes processing procedure procedures protocol protocols guide
  guides guideline guidelines instruction instructions manual tutorial tip tips advice best
  recommendation recommendations recommended suggestion suggestions requirement requirements
  required request requests requested application applications submission submissions registration
  registered register approval approved authorization authorized authority authorities
  authentication verification verified validation confirmation confirmed confirm cancellation
  termination renewal expiration expiry completion completed complete effective start started
  starting end ending begin beginning duration period periods interval frequency daily weekly
  monthly quarterly annual annually yearly hour hours minute minutes seconds day days week weeks
  month months year years quarter morning afternoon evening night deadline timeline milestones
  milestone objective objectives goal goals target targets targeted strategy strategies strategic
  tactic tactics priority priorities initiative initiatives vision mission value values principle
  principles performance progress improvement improvements development developments developer
  developers design designs designer implementation implement maintenance repair repairs replacement
  installation inspection inspections operation operations operational production product products
  productivity quality quantity service services support supports helpdesk help assistance solution
  solutions system systems software hardware platform platforms technology technologies technical
  tech digital online internet web network networks networking server servers cloud device devices
  computer computers machine machines tool tools function functions feature features option options
  setting settings configuration update updates upgrade upgrades version versions release releases
  model models module modules component components interface api apis json xml http https sql html
  css pdf csv ai ml iot crm erp seo faq faqs gps usb cpu gpu ip mac dns ssn npi hr cookie cookies
  browser access accessible accessibility privacy confidential confidentiality compliance regulatory
  regulation regulations regulator legal laws legislation legislative court courts judicial justice
  criminal civil case cases trial hearing appeal settlement judgment verdict attorney attorneys
  lawyer lawyers litigation arbitration dispute disputes enforcement penalty penalties violation
  violations rights obligation obligations responsibility responsibilities duty duties ethics
  ethical standard standards standardized specification specifications specific specifics criteria
  criterion limit limits limitation limitations exclusion exclusions exception exceptions
  restriction restrictions risk risks threat threats vulnerability vulnerabilities mitigation
  prevention preventive protection protective control controls audit audits monitoring monitor
  detection investigation investigations investigative inquiry inquiries enquiry complaint
  complaints issue issues problem problems error errors failure failures warning warnings alert
  alerts notice notices notification notifications resolution resolutions resolve recovery backup
  escalation follow follow-up followup check checks checklist checking government governmental
  federal national international global local regional states united public private community
  communities society societies association associations organization organizations organisation
  organisations organizational foundation corporation corporate company companies enterprise
  enterprises business businesses firm firms industry industries industrial manufacturing retail
  wholesale commerce commercial trade trading group groups team teams staff personnel partner
  partners partnership partnerships stakeholder stakeholders shareholder shareholders committee
  council board commission agency agencies bureau ministry ministries inc incorporated llc ltd
  limited corp plc gmbh co associates holdings estate estates property properties properties'
  residence residential rental rent lease leasing housing house houses home homes household
  apartment apartments land construction renovation contractor contractors plumbing electrical
  electric electricity energy power utility utilities water air oil gas fuel environment
  environmental climate sustainability sustainable renewable waste recycling agriculture
  agricultural farm farms harvest nature natural animal animals pet pets plant plants garden gardens
  gardening forest mountain mountains river lake lakes ocean sea beach island islands valley valleys
  creek canyon trail trails bridge station airport port harbor harbour bay coast coastal north
  northern south southern east eastern western central center centre downtown upper lower inner
  outer left top bottom front back high higher low short large larger small smaller big great good
  better bad main primary secondary tertiary minor core essential basic advanced intermediate
  beginner general special unique common typical regular normal average minimum maximum optimal
  estimated expected actual current final initial original additional extra optional partial entire
  whole various different similar related relevant important significant critical severe mild
  moderate chronic acute positive negative neutral active inactive available unavailable pending
  open opened closed closing free unpaid outstanding overdue unknown none null true false default
  custom customized personal personalized individual individuals person persons people population
  demographic demographics ethnic ethnicity race racial religious religion belief beliefs political
  politics politician election elections electoral ballot ballots vote votes voting democratic
  republican parliament senate congress senator governor mayor minister secretary president
  presidential chairman chairwoman ceo cto cfo coo sexual orientation language languages english
  spanish french german dutch italian portuguese chinese japanese korean arabic hindi russian polish
  turkish swedish danish norwegian finnish greek hebrew latin american british european african
  asian australian canadian mexican brazilian indian irish scottish hispanic latino catholic
  protestant muslim islamic jewish buddhist hindu evangelical methodist baptist orthodox church
  bible history historical cultural culture arts music musical movie movies film films theater
  theatre museum gallery sport sports game games gaming football soccer basketball baseball tennis
  golf hockey swimming running cycling player players coach league championship tournament stadium
  fan fans season seasonal entertainment festival award awards prize winner celebration anniversary
  birthday wedding holiday holidays christmas easter thanksgiving halloween spring autumn monday
  tuesday wednesday thursday friday saturday sunday january february march july september october
  november december mon tue tues wed thu thur thurs fri sat feb apr jun jul aug sep sept oct nov dec
  est pst cst utc gmt cet science sciences scientific scientist scientists mathematics physics
  chemistry biology biological psychology psychological sociology philosophy space planet earth
  solar universe star stars galaxy moon america usa uk eu england britain scotland wales ireland
  france germany spain italy portugal netherlands belgium austria switzerland sweden denmark norway
  finland poland russia ukraine turkey greece europe asia africa australia canada mexico brazil
  argentina colombia chile china japan korea india pakistan egypt nigeria kenya iran iraq syria york
  angeles london berlin madrid rome amsterdam chicago boston seattle texas california florida
  colorado oregon arizona ohio michigan illinois pennsylvania massachusetts minnesota missouri
  maryland kingdom republic empire san santa los las fort mount rio google microsoft
  amazon apple facebook twitter linkedin instagram youtube whatsapp slack zoom github openai azure
  aws android iphone windows linux python java javascript typescript excel word powerpoint outlook
  gmail chrome create creating build make making add adding use using used get getting set setup see
  view views show find search click enter select submit send sent receive received read reading
  write writing run keep take taken give go come look learn know need needs needed want try provide
  provided ensure ensuring maintain maintaining manage managing increase increasing decrease reduce
  reducing improve improving enhance enhanced enhancing achieve understand understanding develop
  developing apply applying identify identifying consider considering explore exploring discover
  join visit save share download upload print copy edit delete remove insert change changes changing
  move compare choose collect collected collection collections gather obtain prepare preparation
  prepared perform performed conduct conducted assign assigned assignment assess assessing determine
  determined determination calculate calculated calculation calculations allocate allocation track
  tracking tracker recording organize organized organizer coordinate coordination communicate
  communication communications collaborate collaboration engage engagement participate participation
  attend attending attendance attendee attendees present presentation presentations presented
  discuss discussion discussions respond solve solving decision decisions choice choices preference
  preferences preferred desired proposed proposal proposals involved affected attached attachment
  attachments enclosed enclosure listed noted observed observation observations created updated
  modified modification modifications adjustment adjustments issued issuing filed filing located
  location locations place places area areas zone zones site sites point points line lines level
  levels range size sizes color colors shape style styles material materials equipment supplies
  supply inventory storage warehouse logistics transportation transport transit traffic fleet
  routine routines habit habits lifestyle life live living lives world worldwide growth trend trends
  impact impacts effect effects effectiveness efficiency efficient capacity capability capabilities
  potential opportunity opportunities challenge challenges success successful satisfaction
  experience experiences expert experts expertise skill skills knowledge competency proficiency
  qualification qualifications career careers retirement pension leave absence benefits' reason
  reasons cause causes purpose purposes scope intent intention factor factors aspect aspects element
  elements variable variables parameter parameters formula equation matrix vector percentage percent
  ratio proportion segment segments segmentation distribution structure structures framework
  frameworks architecture infrastructure layout format formats template templates sheet sheets
  worksheet spreadsheet chart charts graph graphs diagram diagrams map maps screen dashboard
  dashboards button menu label labels tag tags header headers footer column columns row rows cells
  string strings array object objects boolean integer float character characters text texts wording
  paragraph sentence sentences vocabulary grammar spelling translation translate story stories
  narrative poem poetry song songs dance painting drawing craft crafts recipe recipes kitchen dinner
  lunch breakfast coffee tea wine beer chocolate bread cheese sugar salt grocery groceries shopping
  shop store stores insight insights innovation innovations innovative creative creativity creation
  creator creators exclusive offer offers deal deals promotion promotions promotional reward rewards
  loyalty referral conversion conversions click-through banner interactive visual virtual smart
  modern traditional classic luxury affiliation affiliations attestation acknowledgment
  acknowledgement acknowledgments appreciation certify hereby pursuant heretofore aforementioned
  undersigned executed execution governing jurisdiction severability indemnification binding nominee
  nomination nominations petition polling turnout precinct absentee call-to-action opt in-person one
  two three four five six seven eight nine ten hundred thousand million billion half double single
  multiple triple dozen zero ii iii iv vi vii viii ix etc vs jersey yellowstone sought
  filled applicable recovered projections cohesion personalization brokerages influencer subsection
  lemma corollary homogeneous revision contributions macronutrient cardiovascular bicep tricep curls
  dips dumbbell shoulder leg legs chest stretch warm-up cool-down reps sets squats lunges plank
  pushups yoga vinyasa crossfit antiseptic wipes gauze pads bandage gloves specimen imaging mri xray
  palliative respite forensic behavioral cognitive detailed supporting remember subscribed
  appendices secure physical whether expires comprehensive miscellaneous breakdown further continue
  biography biographies techniques technique deductibles onset rest departure arrival pass withheld
  specified investigator investigators poor incorporate charges charge stay intake disclosure
  disclosures regularly domain domains publisher counts functional credits utilize unemployment
  navigate source sources verify channels channel equivalents bench hold covered correspondence
  profile profiles snacks snack platelet internal external occasional drink drinks restaurant
  restaurants latitude longitude coordinates increased decreased servicing strict unauthorized
  expenditures strengths excellent filter filters discharge long-term short-term conservative
  liberal democrat democrats testimonials testimonial mutual recurring adult adults infant youth
  senior seniors junior seniority veteran veterans military army navy fire crime victim suspect
  arrest prison inmate bail appeals clerk bailiff paralegal suppose specifically retrieves extracts
  generates calculates analyzes fetches predicts identifies tracks categorizes integrates manages
  activate enhancement introducing subsequently creates downloads sends provides performs converts
  searches adds removes deletes validates extract generate analyze fetch predict categorize
  integrate convert validate hence thus nevertheless nonetheless accordingly similarly likewise
  conversely alternatively ultimately essentially basically generally typically particularly
  especially notably importantly interestingly surprisingly clearly obviously apparently evidently
  presumably probably possibly certainly definitely absolutely completely entirely totally fully
  partly partially mostly mainly largely nearly almost roughly approximately exactly precisely
  simply merely really actually indeed hopefully thankfully sadly luckily eventually immediately
  quickly slowly suddenly gradually formerly initially originally temporarily permanently frequently
  rarely seldom occasionally constantly nowadays shortly afterwards beforehand meantime regardless
  whichever whatever whenever wherever whoever anyone anything anywhere someone something somewhere
  somehow everything everywhere nothing numerous countless plenty enough dozens ask assume avoid
  allow arrange bring carry clean combine connect contain contribute cool cut define deliver depend
  describe draw drive drop earn eat encourage enjoy establish evaluate examine execute expand expect
  explain express extend face fail fill finish fix focus force gain giving handle hear heat hire
  implementing imagine import indicate inform inspire install interact introduce invest invite
  involve launch lead listen load lose match meet mention mix motivate negotiate operate organise
  overcome persist pick play practice prevent produce promote protect prove pull push put raise
  reach recognize recommend reflect relax rely remind replace represent reserve resist restore
  retain reveal roll sell serve shift shoot sit sleep slow speak spend split spread stand stick stir
  stop strengthen stress suggest swim talk teach tell think throw touch train transform treat trust
  turn unlock wait walk warm wash watch wear wonder worry asking assigning becoming calling caring
  choosing collecting combining comparing completing connecting cooking cutting dealing defining
  delivering describing determining doing drinking driving earning eating encouraging establishing
  evaluating examining expanding explaining feeling finishing fixing focusing generating handling
  helping hiring holding integrating interacting investing inviting involving joining keeping
  launching leading leaving lifting listening looking losing mixing moving navigating negotiating
  offering opening ordering organizing overcoming performing picking placing playing preparing
  preventing producing promoting protecting providing pulling purchasing pushing putting raising
  reaching receiving recognizing recommending reflecting relaxing removing replacing requesting
  requiring researching responding restoring returning reviewing saving seeing selecting selling
  sending serving sharing sitting sleeping speaking spending standing staying stopping storing
  strengthening switching taking talking teaching telling thinking touching transforming treating
  trying turning upgrading validating verifying visiting waiting walking warming washing watching
  wearing winning academic adequate advance aggressive alternative amazing ancient automatic aware
  beautiful boring broad broken busy careful cheap clear clever cold comfortable competitive complex
  concise concrete confident consistent convenient correct crucial dangerous dark dead deep
  delicious dependable difficult diligent dirty distinct diverse dry dynamic eager early easy
  elegant enormous equal excited exciting expensive explicit extensive extreme fair familiar famous
  fantastic fast fat favorite fine flat flexible foreign formal fresh friendly funny fundamental
  generous genuine giant gorgeous graceful green gradual handmade happy hard harsh healthy heavy
  helpful hidden hot huge ideal identical immediate immense impressive incredible independent indoor
  inspiring instant intense interesting invisible joint junk late latest lazy light likely liquid
  lively loose loud lovely low-cost lucky massive mature medium mental mindful missing modest narrow
  native neat necessary noisy obvious odd official opposite organic outdoor parallel particular
  peaceful perfect periodic permanent plain pleasant popular possible powerful practical precise
  pretty proactive productive prominent proper proud pure quick quiet random rapid rare raw ready
  realistic reasonable reliable remarkable remote responsive robust rough round safe scary seamless
  sensitive separate serious shiny shy sick simple skilled slim smooth soft solid spacious spare
  spectacular spicy stable static steady steep strange sudden sufficient suitable super superior
  surprising sweet talented tall temporary tender thick thin tight tiny tired tough toxic
  transparent tricky tropical ultimate unable uncommon unexpected unusual upcoming urban urgent
  useful usual valid valuable vast vibrant vivid voluntary wealthy weird wet wide wild willing
  wonderful wooden worthy wrong adventure affair aim album alcohol alarm algorithm algorithms
  alphabet ancestor angle ankle apology appliance approach approaches argument arguments arm arms
  arrangement arrow art-work artist artists atmosphere atom attack attempt attention attitude
  attraction bag baggage balcony ball balloon band bar barrier basement basket bath bathroom battery
  battle bed bedroom bedrooms behavior behaviors behaviour benchmark bike billing birds bit boat
  bone bones boot border boss bottle bowl box boxes boys brain branches breath brick briefing brush
  bubble bucket bug bugs bulb bullet bundle burden bus cabin cabinet cable cables cake camera campus
  canal candle candy cap carbon carbohydrates cargo carpet carrier cart cartoon castle cat cats
  ceiling chain chair chairs chance chaos charger charity chicken chief circle circuit citizen
  citizens civilization cleaner climb clock clothes clothing clue coat coin collar colleague
  colleagues combination comfort command commitment commitments comparison comparisons competition
  competitor competitors complexity compound concept concepts concern concerns concert conflict
  conflicts confusion connection connections consequence consequences constraint constraints
  construct consultation container containers contest contingencies continuation contrast
  contribution convenience convention cooker cooling copper copyright corn corner correction
  corrections correlation cotton counter counterpart couple coupon courage cousin crash cream
  creature credibility crew crisis critic criticism crop crops crowd crown cruise cup cure curiosity
  curve cushion custody cycle danger darkness daylight debate debt decade decades deck decline
  decoration defeat defence defense defect deficiency deficit degrees delay delays demand demands
  demo demonstration density dental dependence depression depth desert desk destination destinations
  diabetes dialog dialogue dictionary difference differences difficulty difficulties dimension
  dimensions dining dioxide direction directions dirt disaster discovery discrimination dish dishes
  disk display distance diversity dog dogs doll doors doubt draft dragon drama dream dreams dress
  drill drug drugs dust eagle ear ease echo edge edition editorial effort efforts egg eggs elbow
  elevator embassy emission emissions emotion emotions emperor emphasis encounter encryption
  endpoint endpoints enemy engine engines enthusiasm envelope episode equality essay essays essence
  estimate estimates evolution excellence excuse exhibition exit expansion expectation expectations
  expedition explanation explanations explosion export exposure expression expressions extension
  extensions extent eye eyes fabric facade fact facts faculty fairness fame fantasy farmer farmers
  fashion fate father fault favor fear feather federation feet fence ferry fever fiber fiction fight
  finger fingers fish fishing fit flag flame flash flavor flavors flexibility flood flour flow
  flower flowers fluid flying fog folder folders folk forecast forecasts fortune forum fragment
  frame frames fraud freedom freezer friendship fruit fruits frustration furniture future gap gaps
  garage garbage garlic gateway gear generation generations genre gesture ghost gift gifts girl
  girls glasses glove goat goods grade grades graduate graduates grain grandfather grandmother grass
  gravity grid grill ground guarantee guard guess guidance guilt guitar gun hair hallway handbook
  happiness headache heading headlines headquarters heel hell helmet herb heroes highlight
  highlights hint hip hit hobby hobbies hole holes horror horse horses hosting humidity humor hunger
  husband hybrid hygiene ice icon idea ideas identity identities illness illustration imagination
  immigration impression inch incentive incentives inclusion independence infection inflation
  influence influences ingredient ingredients injection ink inn input inputs insect inspiration
  instance instances instrument instruments insulation integration integrations integrity
  intelligence intensity interaction interactions interpretation intervention interventions
  invention invitation invitations iron isolation jacket joke juice jump jungle jury kid kids kidney
  kill kiss kit knee knife knock knot labor laboratories ladder lamp landscape laptop laser laundry
  lawn layer layers leader leaders leadership leaf lean leather leaves legacy legend length lens
  liberty library libraries lid lift lighting lightning lion lip literacy liver lock log logic logo
  logs loop loops lottery lounge luck luggage lung magic magnet majority maker makeup male female
  man mankind manner manufacturer manufacturers marathon margin mark-up marriage mask mass mastery
  mate math matter matters maze meaning meat mechanic mechanical mechanics mechanism mechanisms
  medal mediation meditation memory memories merchant merger merit mess metal meter meters midnight
  mile mileage milk mill mind mindset mine mineral minerals minority miracle mirror missile mistake
  mistakes mixture mode modes moisture mold moment moments momentum mood morale moral mother motion
  motivation motor motorcycle mouse mouth movement movements mud multiplication murder mystery myth
  myths nation nations neck negotiation negotiations neighbor neighborhood neighborhoods nerve nest
  net nightmare node nodes noise nose notebook notion novel novels nuclear obesity occasion
  occasions occurrence offense onion opinion opinions opponent orange orbit orchestra origin origins
  outbreak outfit outline output outputs oven overtime oxygen pace pack package packages packaging
  packet pad paint pair palace panel panels panic paper papers paradise parking particle particles
  passage passenger passengers passion pasta paste patch patches path paths pattern patterns pause
  pavement peace pen pencil perception performer perfume permission permissions personality
  perspective perspectives phase phases phenomenon phrase phrases pie piece pieces pig pile pilot
  pipe pipeline pizza placement plane planets plastic plastics pleasure plot plug pocket podcast
  poet poison pole poll polls pollution pop pork portion portions portrait possession possibility
  possibilities pot potato potatoes pottery pound pounds poverty powder prayer precautions precision
  pregnancy premise premises presence pride priest printer printing prisoner probability processor
  producer producers profits programmer programming prohibition promise propaganda prophet prospect
  prospects prosperity prototype psychiatrist pump punishment pupil purity puzzle quantities quantum
  quest queue quiz rabbit radiation radio rail railway rainbow ranch rank ranking rankings rat
  reaction reactions readers reality realm rebellion receiver reception recession recognition
  reconstruction recruit reduction reductions referee reflection reform refrigerator refugee
  registry regret rehabilitation reinforcement rejection relation relations relationship
  relationships relative relatives relevance relief remainder remedy reminder reminders reporter
  reputation rescue reservoir resident residents resilience resistance resort respect retailer
  reunion revenge revolution rhythm ribbon ride rise ritual robot robots rocket rod roof roots root
  rope rotation route routes rubber rug ruin rule rules rumor sacrifice sadness sail salad salon
  sand sandwich satellite sauce scale scales scandal scenario scenarios scene scenes scent scheme
  scholar scholars scholarship scissors script scripts sculpture seat seats secret secrets sector
  sectors seed seeds selection selections sensation sense sensor sensors sentiment sequence series
  servant shade shadow shame shark sheep shelf shell shelter shield ship ships shirt shock shoe
  shoes shore shortage shot shots shower shuttle siblings side sides sight signal signals
  significance silence silk similarity similarities singles sink sister situation situations sketch
  skin skirt slice slide slides slope smell smile smoke snow soap socket sodium soil soldier
  soldiers sort soul sound sounds soup spatial speakers species spectrum speech speed spell sphere
  spice spirit spoon spot spray square squad stability stack stage stages stair stairs stake statue
  steak steam steel stem stereotype stimulation stimulus stitch stomach strain strand stranger straw
  stream streams streaming streets strike strip stroke struggle studio stuff stupidity subsidy
  substance substances substitute suburb suffering suicide suit sulfur summit sunlight sunset supper
  supplement supplements surface surge surgeon surplus surprise surroundings survival survivor
  suspension swing switch sword symbol symbols symphony syndrome synthesis syntax syrup tail talent
  tank tap tape taste teamwork tear teen teenager telescope temperature temperatures tendency
  tension tent terminal territory terror terrorism textile texture theme themes thing things thought
  thoughts thread threshold throat tide tie tiger tile timber timer timestamp timestamps tin tissue
  toast tobacco toe toilet token tokens tomato tomatoes tone tongue tooth tourism tourist tourists
  towel tower toy toys tradition traditions tragedy transformation transformations transformer
  transition transitions trap trash tray treasure treaty tree trees trek triangle tribe trick tricks
  trigger triggers trophy trouble truth tube tunnel turbine turns twin twist tuple umbrella
  uncertainty uniform union unity usage vacuum variant variants variation variations variety
  vegetable vegetables velocity verse versus vessel vibration victory village villages violence
  virtue virus viruses visibility vitamin vitamins vocal voice volcano volume volumes volunteer
  volunteers voyage wage wake wall wallet walls warfare warmth warrior wave waves weakness weapon
  weapons weather weekend weekends welfare whale wheat wheel wheels whisper widget width wife
  wildlife wind window wing wings wire wireless wisdom wish woman women words workbook workflow
  workflows worship wound wrap wrist writer writers writings yard yield zebra zoo
  de het een en maar dus als toen nu hier daar er ik jij je u uw hij zij ze wij jullie hun hen mijn
  jouw onze ons dit dat deze die wie wat waar wanneer waarom hoe welke niet geen ook nog al wel om
  op aan bij uit van voor naar onder tegen tussen door met zonder tijdens sinds tot na te ter zijn
  waren heeft heb hebben kan kunt kun kunnen zal zult zullen wordt worden moet moeten mag graag
  beste geachte hallo hoi bedankt dank groet groeten vriendelijke hoogachtend alle veel meer
  minder naam voornaam achternaam tussenvoegsel geboortedatum geboorteplaats geslacht leeftijd adres
  straat huisnummer woonplaats plaats telefoon telefoonnummer nummer mobiel datum tijd klant klanten
  klantnummer patiënt medewerker werknemer werkgever afdeling bedrijf organisatie gemeente provincie
  gegevens informatie bericht brief bijlage formulier aanvraag aanmelding afspraak vergadering
  rekening rekeningnummer factuur betaling bedrag totaal verzekering polis polisnummer schade
  dossier dossiernummer zaak rechtbank rapport verslag samenvatting onderwerp betreft vraag vragen
  antwoord hulp dienst producten bestelling levering overeenkomst handtekening ondertekening maandag
  dinsdag woensdag donderdag vrijdag zaterdag zondag januari februari maart mei juni juli augustus
  oktober nederland nederlandse nederlands belgië uur
  der das den dem des ein eine einen einem einer eines und oder aber denn weil wenn ob dass doch nur
  noch schon auch sehr nicht kein keine ich du sie es wir ihr ihre ihren ihrem ihrer ihnen mein
  meine meinen meiner dein deine sein seine seinen unser unsere unseren uns euch euer mir mich dir
  dich ihm ihn dieser diese dieses diesem diesen jeder jede jedes viele mehr wer wo wann warum
  welche welcher welches dort da dann nun jetzt heute morgen gestern bitte danke vielen im auf aus
  bei beim mit nach von vom vor zu zum zur über unter durch für gegen ohne um seit bis während wegen
  zwischen neben ist sind war wird werden wurde wurden hat haben hatte hatten kann können könnten
  könnte möchten möchte muss müssen soll sollen sollte darf laut guten gute abend grüße grüßen
  freundlichen geehrte geehrter liebe lieber vorname nachname familienname geburtsname geburtsdatum
  geburtsort geburtstag geschlecht alter adresse anschrift straße hausnummer postleitzahl plz ort
  wohnort stadt telefon telefonnummer handy uhrzeit uhr zeit kunde kunden kundin kundennummer
  patientin mitarbeiter mitarbeiterin arbeitgeber abteilung firma unternehmen gesellschaft verein
  gemeinde daten kontaktdaten informationen nachricht anlage anhang formular antrag anmeldung
  anfrage buchung bestellung bestellnummer termin besprechung sitzung konto kontonummer rechnung
  zahlung betrag summe versicherung versicherungsnummer police schaden akte aktenzeichen fall
  gericht zusammenfassung betreff frage fragen antwort hilfe unterstützung produkt lieferung vertrag
  vereinbarung unterschrift bestätigung ergebnis ergebnisse teilnehmer teilnehmerin teilnahme
  benutzer nutzer bewerbung interesse gespräch projekt programm liste thema themen teil beispiel
  hinweis meinung buch musik spiel spiele welt leben jahr jahre jahren monat woche menschen leute
  kinder frauen männer damen schüler schule universität montag dienstag mittwoch donnerstag freitag
  samstag sonntag januar februar märz dezember deutschland deutsche deutschen deutscher
  bundesrepublik europa europäische österreich schweiz republik reich
  krieg partei regierung präsident kanzler bundeskanzler millionen milliarden dollar euro prozent
  farbe größe wasser stunden minuten regelmäßige norden süden osten westen ozean insel fluss
  männlich weiblich falls ab zurück weitere neue neuen neuer erste ersten zweite dritte letzte große
  großen kleine hohe ahnung akademie aktion aktivität aktivitäten algorithmus analyse analysen
  anbieter angebot angebote angst anleitung ansatz ansätze anteil anwendung anwendungen anzahl
  arbeit arbeiter arbeiten arbeitsplatz artikel aspekt aspekte assistent aufgabe aufgaben aufnahme
  aufnahmen auge augen ausbildung ausdruck ausdrücke ausgabe ausgaben ausland aussage auswahl
  auswirkung auswirkungen auto autos bäume bedarf bedeutung bedürfnisse begriff begriffe beitrag
  beiträge bereich bereiche beruf besuch besuche besucher betrieb bett beweis bewegung beziehung
  beziehungen bild bilder bildung blick blut boden brot brücke bücher büro charakter chef dach
  darstellung datei dateien datenbank denken diskussion dokument dokumente dorf druck ebene ehe
  eigenschaft eigenschaften einfluss eindruck einkommen einsatz einstellung eltern ende energie
  entscheidung entscheidungen entwicklung entwicklungen erde ereignis ereignisse erfahrung
  erfahrungen erfolg erfolge ergebnissen erklärung erlaubnis ernährung essen experte experten fach
  fachleute fähigkeit fähigkeiten faktor faktoren familie familien fehler feld fenster fernsehen
  feuer figur filme fleisch flug folge folgen formen forscher forschung fortschritt foto fotos
  freiheit freizeit freude freund freunde freunden funktion funktionen garten gebäude gebiet gebiete
  gedanke gedanken gefahr gefahren gefühl gefühle gegend gegenstand gehirn geist geld gemüse gerät
  geräte geschäft geschäfte geschenk geschichte geschichten gesetz gesetze gesicht gesundheit
  gewicht gewinn glaube gleichung glück gott grenze grenzen grund gründe grundlage gruppe gruppen
  hälfte handel händler hände häuser haut herausforderung herausforderungen herstellung himmel
  hinsicht hintergrund hinweise holz hund hunde idee ideen industrie inhalt inhalte institutionen
  jahrhundert jahrhunderts jugend jungen kaffee kampf kapitel karte karten kategorie kenntnisse
  kirche klasse kleidung klima knoten kohle kommunikation kontakt kontext kontrolle konzept konzepte
  körper kosten kräfte krankheit krankheiten krise küche kultur kunst künstler kurs kurse lage lager
  länder landschaft länge laufe lebensmittel lehrer leistung leistungen leiter leitung lektion
  lernen leser lieferungen linie lösung lösungen luft macht mädchen mal mannschaft markt märkte
  maschine maschinen maßnahme maßnahmen materialien mathematik maus medien medizin mehrheit meister
  menge mensch merkmal merkmale metall methode methoden milch mitglied mitglieder mitte mittel
  modell modelle möglichkeit möglichkeiten mund muster mutter nachfrage nachteil nachteile nacht
  nähe nahrung nase natur netz netzwerk niveau noten notiz nutzen nutzung oberfläche objekt objekte
  obst öffentlichkeit öl optionen ordnung organisationen originale paar paare papier personen
  perspektive perspektiven pferd pflanze pflanzen pflege philosophie pläne planung platz politik
  politiker praxis preis preise prinzip probleme produkte produktion prozess prozesse prüfung
  prüfungen punkt punkte qualität quellen rahmen rand raum räume reaktion recht rechte rede regel
  regeln regionen reihe reise reisen rezept richtung risiko risiken rolle rücken ruf ruhe runde
  sache sachen saison sammlung satz sätze schiff schlaf schluss schmerz schmerzen schnee schritt
  schritte schuh schutz schwester sehen seele seite seiten sekunde sekunden selbst sicherheit sicht
  signale sinn situationen soldaten sorge sorgen spaß speicher spiegel spieler sportler sprache
  sprachen staat städte stamm stelle stellen steuer steuern stil stimme stimmen stoff stoffe strom
  struktur strukturen studie studien studium stück stücke stufe suche supermarkt symptome systeme
  tabelle tabellen tätigkeit tätigkeiten tasche tasse tatsache tatsachen technik techniken
  technologie technologien temperatur teile texte theorie theorien tier tiere tisch titel tod typ
  typen übung übungen umgang umgebung umstand umstände umwelt unfall unternehmens unterricht
  unterschied unterschiede untersuchung ursache ursachen urlaub vater veränderung veränderungen
  verantwortung verbindung verbindungen verbraucher verfahren vergangenheit vergleich verhalten
  verhältnis verkauf verkehr verlauf verlust versionen versuch versuche verständnis verwaltung
  verwendung vielfalt vielzahl vögel volk vorschlag vorschläge vorstellung vorteil vorteile wahl
  wahlen wahrheit wald wand wärme ware weg wege weise werbung werk werke werkzeug wert werte wetter
  wettbewerb wille wirkung wirtschaft wissen wissenschaft wissenschaftler wochen wohnung wort worte
  wörter wunsch zahl zahlen zeichen zeile zeiten zeitraum zeitung ziel ziele zimmer zucker zug
  zugang zukunft zusammenhang zustand zustände zweck moderne regulärer reguläre einige einzelne
  verschiedene bestimmte weiter viel wenig wenige sowohl bevor nachdem obwohl jedoch dennoch deshalb
  daher darum dafür dadurch damit dabei daran darauf daraus darin darüber darunter außerdem zudem
  insgesamt insbesondere beispielsweise allerdings natürlich möglicherweise vielleicht
  wahrscheinlich normalerweise meistens manchmal oft häufig immer niemals selten schließlich
  zunächst zuerst danach später früher bald sofort plötzlich gleichzeitig ebenfalls ebenso sogar
  trotz trotzdem sobald solange sofern indem statt stattdessen anstatt verwenden verwende achten
  achte beachten versuchen wählen fügen geben gehen machen lassen beginnen könnt mögliche wichtige
  gesunde ausreichend regelmäßig zwar andere anderen anderer eigene eigenen ganze gesamte gesamten
  hohen kurze lange letzten nächste nächsten obere politische soziale technische wirtschaftliche
  zahlreiche
  le la les un une d l au aux et ou mais donc ni que qui quoi dont où quand pourquoi quel quelle
  quels quelles ce cette ces ma mes ton ta tes son sa ses notre nos votre vos leur leurs tu il elle
  nous vous ils elles y dans sur sous avec sans pour par chez vers entre depuis pendant avant après
  contre selon sont était étaient être ont avait avoir fait peut pouvez pouvons ne pas plus moins
  très bien aussi encore toujours jamais tout tous toute toutes bonjour bonsoir salut merci
  cordialement salutations cher chère madame monsieur mademoiselle veuillez nom prénom prénoms
  naissance lieu sexe âge rue numéro ville pays téléphone portable courriel heure cliente patiente
  employé employeur société entreprise mairie données informations lettre pièce formulaire demande
  inscription réservation rendez-vous réunion compte facture paiement montant assurance contrat
  sinistre affaire tribunal résumé objet sujet réponse aide produit commande livraison lundi mardi
  mercredi jeudi vendredi samedi dimanche janvier février mars avril juin juillet août septembre
  octobre novembre décembre française français république états unis université école mers mer île
  el una unos unas e o pero si quien quién cual cuál cuando cuándo donde dónde como cómo porque por
  para con sin sobre desde hasta hacia según durante contra del era eran fue ser está están estar
  hay han tiene tengo puede puedes pueden podría podrías su sus mi mis tus nuestro nuestra nuestros
  nuestras este esta estos estas ese esa eso esto aquel yo él ellos ellas nosotros usted
  ustedes se lo muy más menos también todo todos toda todas otro otra cada hola buenos buenas días
  tardes noches gracias saludos atentamente estimado estimada querido querida señor señora señorita
  nombre nombres apellido apellidos nacimiento fecha lugar sexo edad dirección calle carretera
  camino avenida número código ciudad país teléfono móvil correo electrónico hora clientes paciente
  empleado empleada empresa sociedad asociación ayuntamiento departamento datos información mensaje
  carta formulario solicitud registro reserva cita reunión cuenta factura pago importe seguro
  contrato póliza siniestro expediente caso informe resumen asunto pregunta preguntas respuesta
  ayuda servicio producto pedido entrega lunes martes miércoles jueves viernes sábado enero
  febrero marzo mayo junio agosto septiembre octubre noviembre diciembre españa española
  español estados unidos república ministerio universidad escuela nuevo nueva santo costa isla
  gli uno non che chi cui quale quali quando dove perché senza sul sulla tra fra dal dalla di
  della dei delle degli alla nel nella nei è sono erano essere hanno ho abbiamo può puoi possono
  potresti mio tuo tua suo sua nostro nostra vostro vostra loro io lui lei noi voi ti ci questo
  questa questi queste quello quella anche ancora già più meno molto tutto tutti tutte ogni ciao
  salve buongiorno buonasera grazie cordiali distinti saluti gentile egregio caro cara cari signor
  signora signorina nome cognome nascita luogo sesso età indirizzo viale piazza numero codice
  postale città paese telefono cellulare posta elettronica ora ore clienti paziente dipendente
  azienda società associazione comune reparto dati informazioni messaggio lettera modulo richiesta
  iscrizione prenotazione appuntamento riunione conto fattura pagamento importo totale assicurazione
  contratto polizza sinistro pratica tribunale rapporto riassunto oggetto domanda domande risposta
  aiuto servizio prodotto ordine consegna lunedì martedì mercoledì giovedì venerdì sabato
  gennaio febbraio aprile maggio giugno luglio settembre ottobre dicembre italia italiana italiano
  stati uniti repubblica università scuola
  os uma umas mas não quem qual onde com sem até dos ao à aos às em nas num numa é são foi
  estão há tem têm pode podem poderia seu seus suas meu minha meus minhas nosso nossa estes esse
  essa isso isto aquele ele ela eles elas nós você vocês lhe muito também já ainda olá oi bom boa
  dia tarde noite obrigado obrigada atenciosamente cumprimentos abraços abraço prezado prezada
  senhor senhora nomes sobrenome apelido nascimento idade endereço morada rua cidade telefone
  celular telemóvel funcionário funcionária sociedade associação prefeitura câmara dados informações
  mensagem formulário inscrição consulta reunião conta fatura valor apólice processo relatório
  resumo assunto pergunta perguntas resposta ajuda serviço produto assinatura segunda terça quarta
  quinta sexta janeiro fevereiro março maio junho julho setembro outubro novembro dezembro brasil
  portuguesa português brasileira ministério público universidade escola polícia
  og på af til med det var har vil skal ikke men hvis når hvor hvad som jeg att och är inte ett från
  efter vid mot hej hei tak takk tack hilsen hälsningar navn namn dato svensk dansk norsk
  za od iz kako ako ili što koji koja koje ovo taj ona oni predsjednik predsednik
  republika države država novi nova w
  z że nie jest są oraz dla przez przy pan pani dzień dobry dziękuję pozdrawiam imię nazwisko
  prezydent v vo pre bol bola po pred pri ktorý ktorá ale aj keď sú prezident vojna в и на не
  что он она они мы вы я с к у о от до из за по для при это как но или если когда где кто все был
  была были есть его её их уважаемый здравствуйте привет спасибо имя фамилия президент министр
  новый новая республика республики
  además ahora algunos algunas algo alguien antes aquí así aún aunque bueno buena casos claro
  comienza crear cuentas cuidado debe deben debes después día semana año años ejemplo ejercicio
  ejercicios entonces espero estoy existe existen finalmente forma gran grande grandes grupo haz
  historia hombre hoy imagina incluso introducción lugares luego mañana manera mejor mientras mundo
  mujer mujeres necesito necesitamos necesitas ninguno nunca opción opciones padre madre parte
  partes persona personas podemos primero primer primera problema problemas proyecto puntos quiero
  quizás recuerda repeticiones resultado sé siempre siguiente solo sólo tal tampoco tan tanto tema
  tiempo tipo tipos trabajo tres utiliza uso vamos ver verdad vez veces vida ya descanso
  calentamiento presidenta presidente segundo tercero nacional internacional mundial instituto
  fundación comunidad gobierno partido congreso programa sistema sistemas análisis revisión
  conclusión metodología objetivo objetivos masculino femenino agora algumas alguns apenas aqui
  assim através bem certo clique coisa coisas depois então esses essas existem evite exemplo
  exemplos exercício exercícios fazer governo hoje homem inclua lembre lembre-se maior maneira
  melhor mesmo mulher outra outras outro outros pessoa pessoas pessoal portanto porém primeiro
  primeira projeto quase quer segue sempre sim sobretudo talvez tempo terceiro trabalho tudo três
  vezes almoço jantar café agachamento agachamentos fundação secretaria secretário estado exército
  banco além alors après-midi assez aucun aucune aujourd'hui autre autres beaucoup besoin cela celui
  celle ceux cependant certains certaines ceci chaque chose choses comme consultez d'abord d'accord
  deux déjà demain dernier dernière désolé enfin ensuite est-ce exemple exemples explication faire
  faites fois grâce groupe histoire homme ici immédiatement j'ai j'aimerais jour jours jusqu'à
  l'article l'on lorsque lors maintenant malgré meilleur meilleure même mieux monde n'hésitez
  n'oubliez nombreux nouveau nouvelle nouveaux ouais oui parfois parce partie personne personnes
  petit petite peut-être plusieurs pourtant premier première problème projet puis puisque qu'est-ce
  quelque quelques quelqu'un raison résultat rien s'il seulement semaine soit surtout tandis
  tellement temps toutefois travail trois trop voici voilà vie vrai président gouvernement parti
  droit développement choisissez évitez utilisez adesso alcuni alcune allora altra altre altri altro
  anno anni appena assolutamente assicurati attraverso avere bene bisogno casa cercare ciò comunque
  consiglio cosa cose così dunque ecco esempio esempi fare fatto forse giorno giorni gruppo
  importante infatti infine iniziare inoltre invece lavoro maggior meglio mentre mese modo mondo
  nessuno niente nuovo nuova oggi oltre oppure persone perciò perfetto piccolo poco poi poiché
  possibile posso prima primo programma progetto proprio qualche qualcosa quindi risultato settimana
  sì soltanto spero spesso subito troppo ultimo usare vero vita volta volte visita partenza partito
  diritto maschio femmina interessato aanbeveling aanbevelingen aantal alleen altijd ander
  antwoorden behalve beide bijvoorbeeld binnen bovendien daarna daarom daarnaast deel denk
  dergelijke dezelfde dingen doe doen doel echter eerst eerste eigen einde elk elkaar enkele gaan
  gebruik geef geleden gelieve genoeg geschiedenis geweldig goed goede groep groot grote hetzelfde
  hoewel huis iedereen iemand iets inclusief indien ja jaar jaren kinderen klein komt krijg langs
  leven lijst maak maand maken manier mensen misschien mogelijk muziek natuurlijk neem nieuw nieuwe
  niemand niets nodig nooit omdat ondanks ongeveer onderzoek ontdek ontvang ooit openbaar oude
  overheid projecten regering rond samen slechts soms steeds stuk systeem tegenwoordig tenslotte
  terug terwijl thuis toch twee vaak vandaag vanaf vanwege vele verder verschillende volgende
  volgens voordat voorbeeld voorbeelden vooral vorige vraagt vrouw vrouwen vrij waarin weken welkom
  wereld werken woord woorden zelfs zie zoals zoek zorg zodat zodra
  `;

export const ORDINARY_WORDS: readonly string[] = ORDINARY.trim().split(/\s+/);

type Branches = Map<string, Branches>;

/** The words left below a branch, the longest first, so the whole word is found. */
const endingsOf = (branches: Branches): string[] =>
  [...branches]
    .flatMap(([sign, rest]) => (sign === "" ? [""] : endingsOf(rest).map((end) => sign + end)))
    .toSorted((a, b) => b.length - a.length);

/** How many letters are branches. Below them a plain list searches as fast and compiles faster. */
const BRANCHING_LETTERS = 3;

function sourceOfBranches(branches: Branches, letter = 0): string {
  if (letter === BRANCHING_LETTERS) {
    const endings = endingsOf(branches);
    return endings.length === 1 ? endings.join("") : `(?:${endings.join("|")})`;
  }
  const sources = [...branches]
    .filter(([sign]) => sign !== "")
    .map(([sign, rest]) => sign + sourceOfBranches(rest, letter + 1));
  if (sources.length === 0) return "";
  const isEnd = branches.has("");
  if (sources.length === 1 && !isEnd) return sources[0] ?? "";
  return `(?:${sources.join("|")})${isEnd ? "?" : ""}`;
}

/** Any of the words, as a tree of their first letters, so the engine reads those once. */
function anyOf(words: Iterable<string>): string {
  const root: Branches = new Map();
  for (const word of words) {
    let branches = root;
    for (const sign of word.match(/\[ \]|\\.|./gu) ?? []) {
      const next: Branches = branches.get(sign) ?? new Map();
      branches.set(sign, next);
      branches = next;
    }
    branches.set("", new Map());
  }
  return `(?:${sourceOfBranches(root)})`;
}

const listOf = (words: string) => words.trim().split(/\s+/);
const spacedListOf = (words: string) =>
  listOf(words).map((word) => word.replaceAll(".", "\\.").replaceAll("_", "[ ]"));
const capitalised = (word: string) => word.charAt(0).toUpperCase() + word.slice(1);

/** Letters as plain ranges, many times faster than \p{L}: Latin, Greek, Cyrillic, marks. */
export const LETTERS = "A-Za-zÀ-ÖØ-öø-ɏ\\u0300-\\u036fͰ-ӿḀ-ỿ";
/** Every capital and a few small letters: a quick first look, \p{Lu} then decides. */
const CAPITALS = "A-ZÀ-ÖØ-ÞĀ-ɏΆ-ΫЀ-ЯҊ-ӿḀ-ỿ";
const SMALL = "a-zß-öø-ɏ\\u0300-\\u036fά-ώа-ӿḀ-ỿ";
/** Hebrew, Arabic, the scripts of India, Japanese, Chinese and Korean have no capitals. */
export const UNCASED =
  "\\u05d0-\\u06ff\\u0900-\\u0dff\\u3040-\\u30ff\\u3400-\\u9fff\\uac00-\\ud7a3";
const WORD_START = `(?<![a-z])(?<![${LETTERS}${UNCASED}0-9_@])`;
const WORD_END = `(?![${LETTERS}0-9_])`;
const LONG_ORDINARY = ORDINARY_WORDS.filter((word) => word.length > 1);
const TITLE_CASE = `${anyOf(LONG_ORDINARY.map(capitalised))}(?:['’]s)?(?![${LETTERS}])`;
const ALL_CAPITALS =
  `${anyOf(LONG_ORDINARY.map((w) => w.toUpperCase()))}(?:['’]S)` + `?(?![${LETTERS}])`;
/** Endings that make a noun in one of the languages, so the word is no name. */
export const NOUN_ENDING =
  "(?:tions?|sions?|ments|ness|it(?:y|ies)|ships?|[^y]ung(?:en)?|heit|keit|schaft|atie|ción|" +
  "ciones|zion[ei]|ção|ções|dades?|ology|logie|logía)";
const NO_NOUN = `(?![${LETTERS}]{3,20}${NOUN_ENDING}(?![${LETTERS}]))`;

/** A word that is written as a name and is not known as anything else. */
const NAME_REST = `[${LETTERS}'’]{0,24}`;
/** "PayRoll" is no surname, "McKay" and "DeVries" are. */
const NO_CAMEL = "(?!(?!Ma?c|D[ei]|L[ae]|Fitz|V[ao]n|Al|El|O[A-Z])[A-ZÀ-Þ][a-zß-ÿ]{1,24}[A-Z])";
const NAME_SHAPE = `${NO_CAMEL}\\p{Lu}(?:['’][A-ZÀ-Þ])?[${SMALL}]${NAME_REST}`;
const NAME = `(?=[${CAPITALS}])(?!${TITLE_CASE})${NO_NOUN}${NAME_SHAPE}`;
const HYPHENATED_NAME = `${NAME}(?:-[${LETTERS}]${NAME_REST}){0,3}`;
const CAPITAL_REST = `(?:(?![a-z])[${CAPITALS}'’]){2,24}(?![${LETTERS}0-9_])`;
const SOME_CAPITALS = `(?=[${CAPITALS}])${CAPITAL_REST}(?:-${CAPITAL_REST}){0,3}`;
const CAPITALS_NAME = `(?!${ALL_CAPITALS})${SOME_CAPITALS}`;
/** Written as a name, whatever the word: for a look around it that must stay cheap. */
const LIKE_A_NAME = `[${CAPITALS}]${NAME_REST}(?:-${NAME_REST}){0,3}`;
/** A name in any writing: also one in a script without capitals. */
const ANY_NAME = `(?:${HYPHENATED_NAME}|${SOME_CAPITALS}|[${UNCASED}]{2,24})`;

const PARTICLE = anyOf(
  listOf(`
  van von vom zu zum zur der den dem de del della dello degli dei di da das do dos du des la le las
  los el al ul ten ter te op in 't bin ibn bint abu ben bar af av y e i san saint st mac mc
  Van Von Der Den De Del Della Degli Di Da Dos Du Des La Le Las Los El Al Ten Ter Bin Ibn Ben San St
`),
);
const SPACE = "[ \\u00a0]";
const JOIN = `${SPACE}{1,2}(?:${PARTICLE}${SPACE}){0,3}(?:[dl]['’])?`;

const STREET = anyOf(
  listOf(`
  Street Str St Road Rd Avenue Ave Av Boulevard Blvd Lane Ln Drive Dr Court Ct Place Pl Way Circle
  Cir Square Sq Parkway Pkwy Highway Hwy Trail Terrace Ter Crescent Close Plaza Park County City
`),
);
const NO_STREET = `(?!(?:[ ][${CAPITALS}]${NAME_REST}){0,2}[ ]${STREET}${WORD_END})`;

const flags = "gu";
const expressionOf = (...parts: string[]) => new RegExp(parts.join(""), flags);
/** What a match needs around it for a reader to see whose name it is. */
const NEAR = { unit: "characters", before: 16, after: 16 } as const;

const FULL_NAME: readonly ReachingPattern[] = [
  {
    ...NEAR,
    expression: expressionOf(
      `(?=${LIKE_A_NAME}${SPACE}{1,2}(?:[${CAPITALS}]|${PARTICLE}[ '’]|[dl]['’]))`,
      WORD_START,
      HYPHENATED_NAME,
      NO_STREET,
      `(?:${JOIN}${HYPHENATED_NAME}){1,5}`,
    ),
  },
  {
    ...NEAR,
    expression: expressionOf(
      `(?=[${CAPITALS}'’]{2,20}[- \u00a0])`,
      WORD_START,
      CAPITALS_NAME,
      `(?:${SPACE}(?:(?:VAN|VON|DER|DEN|DE|DEL|DELLA|DI|DA|DOS|LA|LE|EL|AL)${SPACE})` +
        `{0,3}${CAPITALS_NAME}){1,4}`,
      WORD_END,
    ),
  },
  { ...NEAR, expression: /\p{Script=Han}{1,8}[·・‧]\p{Script=Han}{1,8}/gu },
];

const INITIAL = "\\p{Lu}\\p{M}{0,2}\\.";
const INITIALS: readonly ReachingPattern[] = [
  {
    ...NEAR,
    expression: expressionOf(
      `(?=[${CAPITALS}](?:\\.|[${LETTERS}'’-]{1,40},?[ ][${CAPITALS}](?:\\.|[ ])))` +
        `(?<![${LETTERS}0-9_@.])`,
      `(?:(?!U\\.[ ]?[SKNE]\\.|E\\.[ ]?U\\.)(?:${INITIAL}[ -]?){1,5}(?:${PARTICLE}[ ]){0,3}|`,
      `(?=${LIKE_A_NAME},?[ ]${INITIAL})|(?=${LIKE_A_NAME}[ ]\\p{Lu}[ ](?:${PARTICLE}[ ])` +
        `{0,3}\\p{Lu}))`,
      `${HYPHENATED_NAME}(?:,?[ ](?:${INITIAL}[ -]?){1,4}(?![${LETTERS}0-9]))?`,
    ),
  },
];

/** What stands between a label and its value: marks of bold text, quotes, a colon, table lines. */
const LABEL_SEPARATOR =
  "[*_\"'’\\)\\]\\\\ \\t]{0,6}(?:[:：=]|[ \\t]{1,60}\\|)[*_\"'‘’“”\\\\ " + "\\t|\\[]{0,48}";
const PERSON_LABEL = anyOf(
  spacedListOf(`
  Attn Attention Attendee Contact Contact_person Contact_name Signed Signed_by Prepared_by
  Reviewed_by Approved_by Submitted_by Reported_by Completed_by Performed_by Written_by Created_by
  Requested_by Issued_by Author Patient Customer Client Employee Applicant Claimant Policyholder
  Insured Tenant Landlord Borrower Lender Buyer Seller Owner Witness Beneficiary Guardian Spouse
  Physician Doctor Nurse Provider Manager Supervisor Instructor Trainer Teacher Student Candidate
  Interviewer Interviewee Representative Agent Adjuster Inspector Technician Participant Member
  Donor Voter Caller Speaker Host Guest Recipient Sender User Plaintiff Defendant Petitioner
  Respondent Affiant Requester Requestor Trustee Executor Notary Driver Passenger Assignee Reporter
  Signature Printed Alias Surname Forename Nickname Father Mother Husband Wife Son Daughter Child
  Naam Voornaam Voornamen Achternaam Tussenvoegsel Contactpersoon Klant Patiënt Medewerker
  Werknemer Verzekerde Verzekeringnemer Aanvrager Huurder Verhuurder Koper Verkoper Behandelaar
  Behandeld_door Ondertekend_door Opgesteld_door Ter_attentie_van T.a.v. Tav Partner Echtgenoot
  Echtgenote Begunstigde Tegenpartij Getuige Advocaat Huisarts Bewindvoerder Betrokkene
  Vorname Vornamen Nachname Familienname Geburtsname Ansprechpartner Ansprechpartnerin
  Sachbearbeiter Sachbearbeiterin Kunde Kundin Versicherter Versicherungsnehmer Antragsteller
  Antragstellerin Mieter Vermieter Käufer Verkäufer Zeuge Zeugin Mitarbeiter Arzt Ärztin Bearbeiter
  Unterschrift Verfasser Teilnehmer Patientin Mandant z._Hd. z.Hd. Zu_Händen
  Nom Prénom Prénoms Nom_de_famille Interlocuteur Contact Titulaire Assuré Assurée Locataire
  Propriétaire Bailleur Acheteur Vendeur Témoin Salarié Salariée Médecin Auteur Bénéficiaire
  Demandeur Destinataire Expéditeur Signataire Conjoint
  Nombre Nombres Apellido Apellidos Contacto Persona_de_contacto Cliente Paciente Empleado
  Asegurado Asegurada Tomador Titular Inquilino Arrendatario Arrendador Comprador Vendedor Testigo
  Médico Autor Beneficiario Solicitante Destinatario Remitente Firmado Firma Atendido_por
  Nome Cognome Nominativo Contatto Referente Persona_di_contatto Paziente Dipendente Assicurato
  Assicurata Contraente Intestatario Inquilino Locatore Conduttore Acquirente Venditore Testimone
  Medico Autore Mittente Richiedente Firmatario
  Sobrenome Apelido Nome_completo Contato Pessoa_de_contacto Segurado Segurada Funcionário
  Funcionária Inquilino Locatário Locador Testemunha Beneficiário Destinatário Remetente Assinado
  Navn Fornavn Efternavn Etternavn Namn Förnamn Efternamn Kontaktperson Imię Nazwisko Pacjent
  Klient Meno Priezvisko Ime Prezime Имя Фамилия Отчество Контакт Клиент Пациент नाम పేరు 姓名 名字
`),
);
/** Words before "Name" that say the name is that of a thing. */
const THING_BEFORE_NAME = anyOf(
  listOf(`
  Company Business Product File Project Bank Brand Campaign Plan Program Course School Event
  Organization Organisation Department Team Group Function Tool Model Class Table Column Field
  Database Server Host Domain Dataset Service Policy Medication Drug Test Game Item Task Job Street
  City Country County State Hotel Institution Employer Facility Hospital Clinic Pharmacy Store
  Restaurant Vendor Supplier Property Vehicle Software App Application Package Branch Workflow
  Industry Exercise Ad Form Document Report Survey Study Workshop Training Property User Screen
  Display Provider's Firm Agency Method Metric Channel Segment Scheme Entity Variable Party
`),
);

const camelCased = (key: string) =>
  key.replace(/[_-](\p{L})/gu, (_, letter: string) => letter.toUpperCase());
/** The keys as listed, with a capital, and in camel case. */
const keysOf = (keys: string) =>
  anyOf(listOf(keys).flatMap((key) => [key, capitalised(key), camelCased(key)]));

/** Keys of a JSON object whose value is a person, whatever its capitals. */
const PERSON_KEY =
  "(?:(?:first|last|middle|full|given|family|sur|fore|maiden|nick|display|customer|client|" +
  "patient|" +
  "employee|contact|person|member|guest|passenger|sender|recipient|author|agent|manager|owner|" +
  "holder|user|student|driver|applicant|candidate|witness|doctor|physician|caller|attendee)" +
  "[_ -]?name|author|assignee|attendees?|recipient|contact_person|signed_by|created_by|voornaam|" +
  "achternaam|vorname|nachname|prenom|apellidos?|cognome|sobrenome)";
const CAMEL_KEY =
  "(?:first|last|middle|full|given|family|customer|client|patient|employee|contact|sender|" +
  "recipient|author|user|passenger|guest|member|owner|holder)Name";

/** Keys that hold a person, but a system or a team too: their value is looked at as well. */
const PERSON_ALONE_KEY = keysOf(`
  person people contact customer client patient employee passenger guest tenant user owner manager
  supervisor doctor physician nurse teacher student participant participants member members speaker
  speakers host organizer organiser applicant candidate driver witness caller sender receiver
  reviewer reporter signer signatory beneficiary holder cardholder policyholder claimant colleague
  assigned_to requested_by reported_by approved_by reviewed_by submitted_by prepared_by updated_by
  signed_by owned_by
  persoon contactpersoon klant medewerker afzender ontvanger patiënt huurder deelnemer deelnemers
  behandelaar
  kunde kundin ansprechpartner mitarbeiter absender empfänger teilnehmer mieter bearbeiter
  personne interlocuteur expéditeur expediteur destinataire salarié locataire titulaire
  persona contacto cliente paciente empleado remitente destinatario titular inquilino
  contatto referente paziente dipendente mittente intestatario
  pessoa contato funcionário funcionario remetente destinatário responsável
`);
/** Words in the value of such a key that say it is a system, a team, a thing or a day. */
const NO_PERSON_WORD = anyOf(
  listOf(`
  system service services server support admin administrator root bot assistant agent user users
  human model tool client customer guest member manager owner team department office group staff
  sales marketing billing finance payroll legal security operations engineering product company bank
  store shop school university hospital app application api web website mobile desktop browser
  chrome firefox safari android windows linux iphone google slack github gmail outlook microsoft
  amazon apple facebook email mail mailer daemon newsletter inbox outbox sent draft drafts archive
  notification notifications alert alerts info noreply reply localhost default test example unknown
  anonymous none null undefined true false new old all any everyone nobody other self me you we they
  the this that my your our phone number address street road avenue lane square city country
  today tomorrow yesterday now monday tuesday wednesday thursday friday saturday sunday
  start end left right north south east west online offline active inactive standard premium
  afdeling klantenservice dienst systeem gebruiker onbekend team bedrijf winkel
  abteilung kundenservice dienst benutzer unbekannt firma vertrieb straße
  équipe service système utilisateur inconnu société entreprise boutique rue
  equipo servicio sistema usuario desconocido empresa tienda ventas soporte calle
  squadra servizio utente sconosciuto azienda negozio assistenza via piazza
  equipe serviço usuário desconhecido loja vendas suporte rua
`).flatMap((word) => [word, capitalised(word), word.toUpperCase()]),
);
const STREET_NAME =
  "[a-zß-ÿ]{2,20}(?:straat|laan|weg|plein|gracht|straße|strasse|gasse|platz|allee)";
const NO_PERSON_VALUE =
  `(?:[A-Z]{1,3}["'\\\\]|[^"\\n]{0,60}(?:[0-9_:/@#]|${STREET_NAME}["'\\\\])|` +
  `(?:[^"\\n]{0,60}[ -])?${NO_PERSON_WORD}(?:[ -]|["'\\\\]))`;
const VALUE_NAME = `(?=[${CAPITALS}])${NAME_SHAPE}`;
const PERSON_IN_VALUE = `(?:${PARTICLE}[ ]){0,3}(?:${VALUE_NAME}|${SOME_CAPITALS}|[${UNCASED}]{2,24})`;
const VALUE_QUOTE = "\\\\{0,3}[\"']";
/** What stands between a key and a person: a colon, a list, or an object with a "name". */
const VALUE_START =
  `${VALUE_QUOTE}[ ]{0,2}:[ ]{0,2}(?:\\[[ ]{0,2})?(?:\\{[ ]{0,2}${VALUE_QUOTE}` +
  `(?:[Nn]ame|display_?[Nn]ame)${VALUE_QUOTE}[ ]{0,2}:[ ]{0,2})?${VALUE_QUOTE}`;
const NEXT_IN_LIST = `(?:[^"'\\n]{0,40}${VALUE_QUOTE},[ ]{0,2}${VALUE_QUOTE}${PERSON_IN_VALUE}){0,8}`;

const TITLE = anyOf(
  spacedListOf(`
  Mr Mrs Ms Miss Mx Mstr Master Mister Madam Madame Mme Mlle Mademoiselle Monsieur M Messrs Sir
  Dame Lady Lord
  Dr Drs Doctor Prof Professor Ir Ing Mag Dipl Rev Reverend Father Sister Pastor Rabbi Imam Judge
  Justice Attorney Officer Officers Detective Sergeant Sgt Lt Lieutenant Capt Captain Maj Col
  Colonel Gen
  General Cpl Kpt President Pres Chancellor Senator Sen Rep Governor Gov Mayor Minister Secretary
  King Queen Prince Princess Duke Duchess Emperor Pope Coach Chef Nurse Aunt Uncle
  Herr Herrn Frau Fräulein Hr Fr Doktor König Königin Kaiser Kaiserin Prinz Prinzessin Papst Graf
  Bundeskanzler
  Bundeskanzlerin Kanzler Präsident Präsidentin Richter
  De_heer Dhr Heer Meneer Mevrouw Mevr Mw Mej Mevr Koning Koningin Prins Prinses Burgemeester
  Señor Señora Señorita Sr Sra Srta Sres Don Doña Doctora Lic Licenciado Profesor Profesora
  Presidente Presidenta Rey Reina Príncipe Princesa Papa Juez
  Sig Sigg Signor Signora Signorina Signore Dott Dottore Dottoressa Avv Avvocato Ragioniere Geom
  Prof.ssa Dott.ssa Sig.ra Sig.na Re Regina
  Senhor Senhora Dra Dona Seu Doutor Doutora Professora Rainha Rei
  Fru Frøken Fröken Statsminister Kong Kung Dronning Drottning Pan Pani Pana Panu Panią Gospodin
  Gospođa
  Docteur Maître Me Mgr Président Présidente Roi Reine
  Predsednik Predsjednik Premijer Prezident Kráľ Cisár Pápež Kralj Car Sultán
  Господин Госпожа Доктор Профессор Президент Король Королева Император Министр
`),
);
const SMALL_TITLE = anyOf(
  spacedListOf(`
  mr mrs ms dr prof dott.ssa sig.ra prof.ssa herr frau dhr mevr mw heer mevrouw meneer mme mlle
  monsieur madame sr sra
  señor señora señorita don doña sig signor signora dott dottoressa senhor senhora fru lord king
  queen prince princess president presidente premier minister general colonel captain judge doctor
  professor kung prins hertig kong prinz könig bundeskanzler koning kralj predsjednik predsednik
  premijer ministar prezident kráľ cisár sultán generál architekt král pápež pan pani
  gospodin gospođa господин госпожа президент король император принц герцог лорд профессор доктор
  papa rey reina rei rainha ministro deputado senador roi reine président coach manager author
  singer actor director composer artist writer friend brother sister father mother wife husband
  son daughter
  freund freundin bruder schwester vater mutter autor autorin sänger regisseur trainer
  vriend vriendin broer zus vader moeder schrijver acteur collega
  ami amie frère sœur père mère auteur acteur collègue réalisateur
  amigo amiga hermano hermana padre madre autor actor colega entrenador
  amico amica fratello sorella autore attore collega allenatore
`),
);
/** Roles that name somebody in the text of a file, a claim or a report. */
const ROLE = anyOf(
  listOf(`
  patient customer client employee applicant claimant policyholder insured tenant landlord borrower
  lender buyer seller owner witness beneficiary guardian spouse physician provider supervisor
  instructor trainer teacher student candidate interviewer representative agent adjuster inspector
  technician participant member donor voter caller speaker host guest recipient sender user
  plaintiff
  defendant petitioner respondent affiant notary driver passenger assignee undersigned homeowner
  cardholder holder resident employer attorney nurse player athlete officer consultant contractor
  klant patiënt medewerker werknemer verzekerde verzekeringnemer aanvrager huurder verhuurder koper
  verkoper getuige advocaat huisarts ondergetekende bewoner deelnemer gebruiker
  Kunde Kunden Kundin Patient Patientin Mitarbeiter Mitarbeiterin Versicherter Versicherten
  Antragsteller Mieter Mieterin Vermieter Käufer Verkäufer Zeuge Zeugin Bewohner Teilnehmer
  Benutzer Arzt Ärztin Anwalt Anwältin Kollege Kollegin
  client cliente assuré assurée locataire propriétaire acheteur vendeur témoin salarié salariée
  médecin avocat soussigné utilisateur participant paciente empleado empleada asegurado asegurada
  inquilino comprador vendedor testigo médico abogado abogada usuario usuaria participante
  paziente dipendente assicurato assicurata acquirente venditore testimone medico avvocato utente
  partecipante segurado segurada funcionário funcionária testemunha advogado advogada usuário
  Patient Customer Client Employee Applicant Claimant Policyholder Tenant Borrower Buyer Seller
  Owner Witness Beneficiary Member Participant Candidate Host Guest Seller Landlord Driver
`),
);
const INTRODUCTION = anyOf(
  spacedListOf(`
  name_is Name_is name's names_are called named I_am I'm I’m i_am i'm I,_ this_is This_is it's It's
  signed_by by_the_name_of known_as speak_to speak_with contact ask_for order_of behalf_of
  account_of
  naam_is heet ik_ben Ik_ben Ik,_ dit_is Dit_is genaamd met_naam namens spreekt_met
  Name_ist name_ist heiße heißt heisse heisst ich_bin Ich_bin Ich,_ hier_ist Hier_ist namens genannt
  hier_spricht im_Auftrag_von
  m'appelle s'appelle m’appelle s’appelle je_suis Je_suis c'est C'est nom_est prénom_est nommé
  nommée appelé appelée Je,_ je_soussigné Je_soussigné soussignée de_la_part_de au_nom_de
  me_llamo Me_llamo se_llama nombre_es apellido_es soy Soy Yo,_ llamado llamada en_nombre_de
  mi_chiamo Mi_chiamo si_chiama nome_è cognome_è sono Sono Io,_ chiamato chiamata per_conto_di
  a_nome_di
  me_chamo Me_chamo chamo-me se_chama nome_é sou Sou Eu,_ chamado chamada em_nome_de
  jeg_hedder jeg_heter jag_heter Jeg_er Jag_är hedder heter nazywam_się jestem Jestem volám_sa
  зовут मेरा_नाम నా_పేరు
`),
);

/** A word a sentence has before somebody who does or gets something. */
const BEFORE_PERSON = anyOf(
  spacedListOf(`
  by for with to from that if and said says told asked contact call reach help ensure of about
  than when while assist engage
  assess met_with because whether as where
  door voor met naar van dat als en of om bel dan omdat
  von für mit dass ob sagte
  por para con a que si y de al contactar llamar dijo
  par pour avec à que si et de contacter chez
  da per con a che se e di dal contattare
  por com para que se e disse diz ao
  sade säger sagde rekao_je сказал сказала говорит от для
`),
);
/** A word a sentence has right after somebody who is or does something. */
const AFTER_PERSON = anyOf(
  spacedListOf(`
  is was has had will would can could may might must should shall does did needs wants likes loves
  works lives resides plays runs leads owns holds uses takes makes gets gave went came said says
  told asked asks wrote writes called calls mentioned mentions noted notes reported reports stated
  states provided provides brings brought believes thinks feels felt recalls recalled identifies
  identified expressed agreed agrees agree requested requests received receives signed submitted
  joined
  joins started began completed shared shows showed demonstrated presents presented participated
  attended appears appeared seemed remains continues continued became speaks spoke scored served
  serves studied studies visited reached confirmed explained described added replied responded
  recommended suggested aims seeks hopes plans expects requires prefers enjoys struggles suffers
  decided wins won lost left died married met opened moved returned worked lived born aged age
  who whose whom also then never often currently recently and or himself herself your you
  et_al see we i she he they could please thank a an not here just
  hat ist war wird kann soll muss will möchte hatte wurde schreibt schrieb sagt sagte arbeitet wohnt
  lebt plant sucht braucht benötigt bittet spielt macht geht kommt hilft meint nutzt und oder
  geboren
  heeft had wordt kan zal moet wil zei zegt schrijft schreef werkt woont zoekt gebruikt maakt gaat
  komt speelt vraagt vroeg geeft werd en of uw je kun kunt zou geboren
  est était sera peut doit veut avait dit écrit travaille habite vit utilise cherche demande aime
  souhaite né née vous nous je et ou à pourriez pouvez
  ha es era fue será está estaba puede debe quiere dijo dice escribe trabaja vive busca usa pide
  tiene nació
  nacido nacida y su tu por necesita podría
  è fu sarà può deve vuole disse ha_detto dice scrive lavora abita cerca chiede nato nata e ed
  vuoi puoi
  deve_essere utilizza
  é foi está estava pode deve quer disse diz escreve trabalha mora vive procura usa tem teve
  nasceu e você
  sagde siger var är sade säger och og blev ble bliver
  je_rekao je bol bola povedal povedala a był była jest powiedział powiedziała
  сказал сказала говорит был была и пишет
`),
);
const SENTENCE_START = `(?<=^|[\\n.!?:;'"“‘(|>*•-][ ]{0,3})`;

/** One person by a single name: "Mara has called", "Mara's file", "for Mara", "..., Mara.". */
const BESIDE_PERSON: ReachingPattern = {
  ...NEAR,
  expression: expressionOf(
    `(?=[${CAPITALS}][${LETTERS}])(?!${TITLE_CASE})${WORD_START}`,
    `(?:(?=${LIKE_A_NAME}(?:(?<=['’]s?)[ ]|[ ]?[${UNCASED}]))|`,
    `(?<=[${SMALL}][ ][*"'“‘]{0,2})(?<=[^${LETTERS}]${BEFORE_PERSON}[ ][*"'“‘]{0,2})|`,
    `(?<=[a-zß-ÿ0-9],[ ])(?=${LIKE_A_NAME}[ ]?(?:[.?!,;)]|[a-zß-ÿ]))|`,
    `(?<=^|\\n[*_]{0,2}|\\|[ ]{0,3})(?=${LIKE_A_NAME}(?:[*_]{0,2}[ ]?:[*_ ]|[ ]{0,60}\\|))|`,
    `${SENTENCE_START}(?=${LIKE_A_NAME}(?:,|[*_]{2}|[ ]\\([^()\\n]{1,30}\\))?[ ]`,
    `(?:${AFTER_PERSON}${WORD_END}|[${UNCASED}])))`,
    HYPHENATED_NAME,
  ),
};

/** What says that a person follows: a label, a title, a role or an introduction. */
const LABELLED =
  `(?:${PERSON_LABEL}(?:[ ]\\([^()\\n]{1,24}\\)|(?:['’]s)?[ ][Nn]ame|` +
  `[ ]of[ ][${LETTERS}]{2,16})?|` +
  `(?<!${THING_BEFORE_NAME}[ ])(?:[Nn]ames?|NAME))${LABEL_SEPARATOR}`;
const AFTER_TITLE = `\\.?[ ](?:${TITLE}\\.?[ ]){0,2}(?:${INITIAL}[ ]?){0,3}`;
const TITLED = `${TITLE}${AFTER_TITLE}`;
const SMALL_TITLED = `${SMALL_TITLE}${AFTER_TITLE}`;
const IN_A_ROLE = `${ROLE},?[ ]`;
const INTRODUCED = `${INTRODUCTION},?[ ]?["'“‘*]{0,3}(?:${TITLE}\\.?[ ]){0,2}`;

const CONTACT_PERSON: readonly ReachingPattern[] = [
  {
    ...NEAR,
    expression: expressionOf(
      WORD_START,
      // A label or a title says who follows, so there even a word that is also ordinary is a name.
      `(?:(?:${LABELLED}|${TITLED})${PERSON_IN_VALUE}|`,
      `(?:${SMALL_TITLED}|${IN_A_ROLE}|${INTRODUCED})(?:${PARTICLE}[ ]){0,3}${ANY_NAME})`,
    ),
  },
  {
    ...NEAR,
    expression: expressionOf(
      `["'](?:[a-z]{1,20}[_ -]){0,2}(?:${PERSON_KEY}|${CAMEL_KEY})["'][ ]{0,2}:[ ]{0,2}`,
      `\\[?["'](?=[${LETTERS}]{2})`,
    ),
  },
  {
    ...NEAR,
    after: 48,
    expression: expressionOf(
      WORD_START,
      "(?:[Mm]y[ ](?:(?:first|last|full|middle)[ ])?name(?:['’]s|[ ]is)|[Mm]ijn[ ]naam[ ]is|" +
        "[Mm]ein[ ]Name[ ]ist|[Ii]ch[ ]hei(?:ß|ss)e|[Ii]k[ ]heet|[Jj]e[ ]m['’]appelle|" +
        "[Mm]e[ ]llamo|" +
        "[Mm]i[ ]nombre[ ]es|[Mm]i[ ]chiamo|[Mm]e[ ]chamo|[Mm]eu[ ]nome[ ]é|" +
        "(?:hi|hey|hello|hoi|hallo|hola),?[ ](?:it['’]s|this[ ]is|i['’]?m|i[ ]am|dit[ ]is|soy)|" +
        "the[ ](?:order|account|file|claim|policy|case|booking|profile|record|address)[ ]of)",
      `[ ](?!(?:the|a|an|my|our|your|this|that|these|not|all|each|any|de|het|een)[ ])` +
        `(?=[${LETTERS}])`,
    ),
  },
  {
    ...NEAR,
    after: 48,
    expression: expressionOf(
      `(?<=["“\\n][ ]{0,2}|^)(?:[Tt]his[ ]is|[Hh]ier[ ]ist|[Dd]it[ ]is)[ ]`,
      `(?!(?:the|a|an|my|our|your|not|all|why|what|how|where|when|just|very|so|een|het|de|ein` +
        `|eine)[ ])`,
      `(?=[a-zß-ÿ-]{2,20}[ ][a-zß-ÿ -]{2,60}[ ](?:from|here|speaking|van|von|aus|uit)[ ])`,
    ),
  },
  {
    ...NEAR,
    after: 32,
    expression: expressionOf(
      `["'](?:[a-z]{1,20}[_ -]){0,2}${PERSON_ALONE_KEY}${VALUE_START}(?!${NO_PERSON_VALUE})`,
      PERSON_IN_VALUE,
      NEXT_IN_LIST,
    ),
  },
  BESIDE_PERSON,
];

const GREETING_WORD = anyOf(
  spacedListOf(`
  Hi Hello Hey Dear Howdy Greetings Welcome Good_morning Good_afternoon Good_evening Good_day
  Morning Hiya Yo To Thanks Thank_you Congratulations Congrats Sorry
  Hallo Hoi Hé Dag Beste Geachte Lieve Waarde Goedemorgen Goedemiddag Goedenavond Goedendag Welkom
  Bedankt Dank_je Dank_u Gefeliciteerd
  Lieber Liebe Geehrter Geehrte Sehr_geehrter Sehr_geehrte Guten_Tag Guten_Morgen Guten_Abend Moin
  Servus Grüezi Grüß_Gott Willkommen Danke Vielen_Dank Herzlichen_Glückwunsch
  Bonjour Bonsoir Salut Coucou Cher Chère Chers Chères Bienvenue Merci Félicitations
  Hola Buenos_días Buenas_tardes Buenas_noches Buen_día Estimado Estimada Estimados Querido Querida
  Apreciado Apreciada Bienvenido Bienvenida Gracias Felicidades
  Ciao Buongiorno Buonasera Salve Caro Cara Gentile Gentilissimo Gentilissima Egregio Egregia
  Spettabile Benvenuto Benvenuta Grazie Ehi Cari
  Olá Oi Bom_dia Boa_tarde Boa_noite Prezado Prezada Querido Querida Exmo. Exma. Ilmo. Ilma.
  Bem-vindo Bem-vinda Obrigado Obrigada Parabéns
  Hej Hei Kære Kjære Käre Kära Bästa Cześć Witam Drogi Droga Szanowny Szanowna Ahoj Vážený Vážená
  Zdravo Bok Dragi Draga Poštovani Poštovana
  Привет Здравствуйте Уважаемый Уважаемая Дорогой Дорогая Спасибо
  नमस्ते नमस्कार हैलो हाय प्रिय नमस्कारम् హలో హాయ్ నమస్కారం నమస్తే ప్రియమైన నమస్కారములు
`),
);
const SMALL_GREETING =
  "(?:hi|hello|hey|dear|hallo|hoi|beste|liebe|lieber|bonjour|salut|cher|chère|hola|ciao|caro|" +
  "cara|" +
  "olá|oi|hej|thanks|thx|bedankt|danke|merci|gracias|grazie|obrigado)";
const ADDRESSED_TO_ANYONE =
  "there|all|everyone|everybody|team|guys|folks|friends?|sir|madam|again|and|i|im|we|" +
  "my|can|" +
  "could|please|what|how|the|this|for|to|you|so|wereld|world|allemaal|zusammen|alle|tout|tous|à|" +
  "todos|tutti|a|gente|pessoal|chat|gpt|bot|assistant|customers?|clients?|klant(?:en)?|" +
  "relatie|heer|mevrouw|" +
  "kunden?|clientes?|clienti|colleagues?|collega|kollegen|members?|users?";
const notStartingWith = (words: string) => `(?!(?:${words})(?![\\p{L}\\p{M}]))`;
const NO_ADDRESS = notStartingWith(ADDRESSED_TO_ANYONE);
const NO_CAPITAL_ADDRESS = notStartingWith(
  ADDRESSED_TO_ANYONE.split("|").map(capitalised).join("|"),
);

const TIME_STAMP =
  "(?<![\\d:.,/-])\\d{1,2}:\\d{2}(?::\\d{2})?(?:[ ]?[AaPp]\\.?[Mm]\\.?)?\\]?[ ](?:-[ ])?";

const GREETING: readonly ReachingPattern[] = [
  {
    ...NEAR,
    expression: expressionOf(
      `(?:${TIME_STAMP}|${WORD_START}${GREETING_WORD}`,
      `(?:[ ](?:${TITLE}|${SMALL_TITLE}|${ROLE})\\.?){0,3},?[ ])`,
      `(?:${INITIAL}[ ]?){0,3}(?:${PARTICLE}[ ]){0,3}${ANY_NAME}`,
    ),
  },
  {
    ...NEAR,
    // "To" also stands in headings; after any other greeting even an ordinary word is a name.
    expression: expressionOf(
      `${WORD_START}(?!To[ ])${GREETING_WORD},?[ ]${NO_CAPITAL_ADDRESS}${PERSON_IN_VALUE}`,
    ),
  },
  {
    ...NEAR,
    expression: expressionOf(
      `(?<=^|[\\n"'>:][ ]{0,2})(?:${SMALL_GREETING}|${GREETING_WORD})`,
      `[ ]${NO_ADDRESS}[a-zß-ÿа-я][${LETTERS}'’-]{1,24}` +
        `(?:[ ][${LETTERS}][${LETTERS}'’-]{1,24})?[ ]?[,!\\n]`,
    ),
  },
];

const CLOSING = anyOf(
  spacedListOf(`
  Sincerely Sincerely_yours Yours_sincerely Yours_truly Yours_faithfully Yours Respectfully
  Respectfully_yours Respectfully_submitted Regards Best_regards Kind_regards Warm_regards
  Warmest_regards Many_regards With_regards With_kind_regards With_best_regards Best Best_wishes
  All_the_best Warmly Cheers Thanks Many_thanks Thanks_again Thank_you Thanks_in_advance
  Thank_you_in_advance Cordially Take_care Love Signed Kind_Regards Best_Regards Warm_Regards Rgds
  Met_vriendelijke_groet Met_vriendelijke_groeten Vriendelijke_groet Vriendelijke_groeten
  Met_hartelijke_groet Hartelijke_groet Hartelijke_groeten Groet Groeten Groetjes Hoogachtend
  Met_groet Alvast_bedankt Bij_voorbaat_dank Mvg Liefs Bedankt
  Mit_freundlichen_Grüßen Mit_freundlichen_Grüssen Mit_freundlichem_Gruß Freundliche_Grüße
  Freundliche_Grüsse Mit_besten_Grüßen Beste_Grüße Viele_Grüße Liebe_Grüße Herzliche_Grüße
  Schöne_Grüße Hochachtungsvoll Mfg MfG LG VG Vielen_Dank Gruß Grüße Danke
  Cordialement Bien_cordialement Très_cordialement Bien_à_vous Sincères_salutations
  Salutations_distinguées Meilleures_salutations Amicalement Bonne_journée Merci Merci_d'avance
  Bises Cdt
  Atentamente Un_saludo Saludos Saludos_cordiales Un_cordial_saludo Cordialmente Muchas_gracias
  Gracias Un_abrazo Abrazos Le_saluda_atentamente Gracias_de_antemano
  Cordiali_saluti Distinti_saluti Cordialmente Saluti Un_saluto Un_caro_saluto In_fede Grazie
  Grazie_mille A_presto
  Atenciosamente Cumprimentos Com_os_melhores_cumprimentos Melhores_cumprimentos Cordialmente
  Abraços Um_abraço Abraço Obrigado Obrigada Att Att.
  Med_venlig_hilsen Venlig_hilsen Med_vennlig_hilsen Vennlig_hilsen Hilsen Med_vänliga_hälsningar
  Vänliga_hälsningar Hälsningar Mvh Mange_tak Tack Tak
  Z_poważaniem Pozdrawiam Z_wyrazami_szacunku S_pozdravom S_úctou Srdačan_pozdrav Pozdrav
  С_уважением С_наилучшими_пожеланиями Всего_доброго
`),
);
const QUOTED = "[>*_|\"'“ \\t]{0,6}";

const SIGN_OFF: readonly ReachingPattern[] = [
  {
    unit: "lines",
    before: 0,
    after: 5,
    expression: expressionOf(
      `(?<=^|\\n|["“>])${QUOTED}(?:${CLOSING}|(?:${CLOSING})[,]?[ ]and[ ](?:kind[ ]|best[ ])` +
        `?regards)`,
      `[*_]{0,2}[ ]?[,.!;:–-]{0,2}[*_ \\t]{0,4}(?:\\r?\\n|$)`,
    ),
  },
  {
    ...NEAR,
    after: 60,
    expression: expressionOf(
      `(?=[${CAPITALS}bkwrtcgsm])`,
      `(?:(?<=(?:^|[\\n.!?>])[ ]{0,2})(?:${CLOSING}|(?:best|kind|warm)?[ ]?regards|thanks|` +
        `cheers|groetjes|`,
      `saludos|mvg)[ ]?[,.!–-]{0,2}[ ]{1,2}(?=${LIKE_A_NAME}[ ]?(?:[${CAPITALS}\\n,(|<]|$))|`,
      `(?<=_{3}[ ]{0,2}\\r?\\n{1,2})|(?<=\\n[ ]{0,3}(?:--|—|–)[ ]?\\n?))${ANY_NAME}`,
    ),
  },
];

const HEADER_FIELD = anyOf(
  spacedListOf(`
  From To Cc CC Bcc BCC Reply-To Sender Delivered-To Return-Path Resent-From Forwarded_by
  Van Aan Kopie Beantwoorden Afzender Ontvanger Von Kopie Absender Empfänger Antwort_an
  Expéditeur Destinataire Répondre_à Para Copia De_la_part_de Remitente Destinatario
  Mittente Responder_a Rispondi_a Remetente Destinatário Till Från Fra Til Kopi Od Do Komu Kópia
  От Кому Копия Отправитель Получатель
`),
);
/** Header fields that are short everyday words too: they count beside another field only. */
const SHORT_FIELD = "(?:An|A|À|De|Da)";
const OTHER_FIELD = anyOf(
  spacedListOf(`
  Subject Date Sent To Cc From Onderwerp Datum Verzonden Aan Van Betreff Gesendet Datum An Von
  Objet Envoyé À De Date Asunto Enviado Para Fecha Oggetto Inviato A Data Assunto Emne Ämne
`),
);
/** Keys of a mail in JSON that hold who sent it or who gets it. */
const HEADER_KEY = keysOf(`
  from to cc bcc sender recipient recipients reply_to reply-to forwarded_by delivered_to
  van aan afzender ontvanger von absender empfänger expéditeur destinataire
  remitente destinatario mittente remetente destinatário
`);
const MAIL_VALUE = `(?=[^"@\\n]{2,60}<[^"@\\s]{1,64}@)`;
const HEADER_COLON = "[*_]{0,2}[ ]?:[*_]{0,2}[ \\t]{0,8}";
const HEADER_START = `(?<=^|[\\n"“]${QUOTED})`;
const REST_OF_LINE = { unit: "lines", before: 0, after: 0 } as const;
const WROTE =
  "(?:wrote|schreef|schrieb|a[ ]écrit|escribió|ha[ ]scritto|escreveu|skrev|napisał\\(?a?\\)?|" +
  "napísala?|je[ ]napisao|написала?)";

const MAIL_HEADER: readonly ReachingPattern[] = [
  {
    ...REST_OF_LINE,
    expression: expressionOf(
      HEADER_START,
      HEADER_FIELD,
      HEADER_COLON,
      `(?=(?:"|'|<)?(?:${NAME_SHAPE}|${SOME_CAPITALS}|[${UNCASED}]{2}|[^\\s@]{1,64}@))`,
    ),
  },
  {
    ...REST_OF_LINE,
    expression: expressionOf(
      HEADER_START,
      SHORT_FIELD,
      HEADER_COLON,
      `(?=[^\\n@]{0,120}@|[^\\n]{1,120}\\r?\\n${QUOTED}${OTHER_FIELD}${HEADER_COLON})`,
    ),
  },
  {
    ...NEAR,
    after: 32,
    expression: expressionOf(
      `["']${HEADER_KEY}${VALUE_START}(?:${MAIL_VALUE}|(?!${NO_PERSON_VALUE})${PERSON_IN_VALUE}`,
      `${NEXT_IN_LIST})`,
    ),
  },
  {
    ...NEAR,
    before: 48,
    expression: /<(?:mailto:)?[\p{L}\p{N}._%+-]{1,64}@(?=[\p{L}\p{N}.-]{1,120}>)/gu,
  },
  {
    ...NEAR,
    before: 120,
    after: 1,
    expression: expressionOf(
      `(?=[wsaehnjн])(?<=[${LETTERS}>)\\],][ ]{1,2})` + `${WROTE}[ ]?(?:[^\\n:]{0,60})?:`,
    ),
  },
];

const NAMED_PATTERNS = {
  sign_off: SIGN_OFF,
  mail_header: MAIL_HEADER,
  greeting: GREETING,
  contact_person: CONTACT_PERSON,
  initials: INITIALS,
  full_name: FULL_NAME,
} as const satisfies Record<string, readonly ReachingPattern[]>;

export type NamedPattern = keyof typeof NAMED_PATTERNS;

export function namedPatternsOf(name: NamedPattern): readonly ReachingPattern[] {
  return NAMED_PATTERNS[name];
}
