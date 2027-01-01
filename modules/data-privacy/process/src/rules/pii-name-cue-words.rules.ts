/**
 * The words the local name check reads beside a name: titles, greetings, labels, street words.
 * Sources: modules/data-privacy/process/WORD-LISTS-NOTICE.md
 * Spec: modules/data-privacy/specs/pii-local-names.feature
 */

/** What a word says of the name beside it. */
export type CueKind =
  | ""
  | "title"
  | "greeting"
  | "named"
  | "speech"
  | "place"
  | "street"
  | "company"
  | "article"
  | "calendar"
  | "term";

export const CUE_WORDS: Readonly<Record<Exclude<CueKind, "">, string>> = {
  title:
    "mr mrs ms miss mx mister master madam madame sir dame lady lord dr drs doctor prof " +
    "professor rev reverend father pastor priest rabbi imam bishop archbishop cardinal pope " +
    "judge justice attorney officer detective inspector sergeant sgt lieutenant lt captain capt " +
    "major maj colonel col gen corporal cpl private commander admiral marshal sheriff constable " +
    "president pres chancellor senator sen congressman congresswoman representative rep governor " +
    "gov mayor minister ambassador secretary premier queen princess duchess empress sultan " +
    "sheikh countess coach nurse aunt uncle grandpa grandma director chairman chairwoman " +
    "chairperson ceo cto cfo " +
    "dhr mevr mw mej heer meneer mevrouw mijnheer juffrouw ir ing dokter burgemeester wethouder " +
    "staatssecretaris koning koningin prins prinses paus kardinaal bisschop pastoor dominee " +
    "rechter officier advocaat notaris generaal kolonel kapitein oom tante opa oma voorzitter " +
    "directeur trainer bondscoach gouverneur ambassadeur commissaris kanselier " +
    "herr herrn frau fräulein hr fr doktor dipl mag präsident präsidentin bundeskanzler " +
    "bundeskanzlerin kanzler kanzlerin bundespräsident ministerpräsident ministerpräsidentin " +
    "bürgermeister bürgermeisterin oberbürgermeister außenminister finanzminister innenminister " +
    "könig königin kaiser kaiserin prinz prinzessin papst graf gräfin herzog bischof pfarrer " +
    "richter richterin oberst hauptmann leutnant onkel direktor vorsitzender vorsitzende " +
    "m mm mme mlle monsieur messieurs mesdames mademoiselle me maître docteur professeur " +
    "président présidente ministre roi reine empereur impératrice princesse duc duchesse comte " +
    "comtesse pape évêque abbé père sœur juge général capitaine commandant maire chancelier " +
    "chancelière sénateur député oncle directrice entraîneur " +
    "sr sra srta sres señor señora señorita don doña dra doctora licenciado licenciada lic " +
    "ingeniero ingeniera profesor profesora presidente presidenta expresidente ministro ministra " +
    "rey reina príncipe princesa emperador papa cardenal obispo padre fray sor juez jueza " +
    "capitán coronel teniente alcalde alcaldesa gobernador gobernadora canciller senador " +
    "senadora diputado diputada tío tía entrenador secretario " +
    "sig signor signora signorina signore dott dottor dottore dottoressa dssa avv avvocato " +
    "avvocata geom ingegnere ragioniere professore professoressa re regina principe principessa " +
    "imperatore vescovo cardinale generale colonnello capitano tenente sindaco governatore " +
    "cancelliere senatore deputato zio zia commissario presidentessa allenatore onorevole " +
    "senhor senhora dona seu doutor doutora professora rei rainha imperador bispo capitão " +
    "prefeito prefeita governador governadora chanceler deputado deputada vereador tio tia " +
    "técnico delegado juiz juíza " +
    "fru frk frøken fröken statsminister statsministeren udenrigsminister utrikesminister " +
    "finansminister kong kongen kung kungen dronning dronningen drottning prinsesse prinsessan " +
    "præsident presidenten præsidenten biskop pave borgmester borgmesteren ordfører borgmästare " +
    "farbror " +
    "pan pani pana panu panią panem państwo prezydent prezydenta król królowa książę papież " +
    "biskup ksiądz burmistrz generał " +
    "pán paní prezident prezidenta predseda predsedníčka premiér kráľ kráľovná knieža cisár " +
    "pápež kardinál ministerka generál strýko teta " +
    "gospodin gospođa gospođica predsednik predsjednik predsednica predsjednica premijer " +
    "premijerka ministar ministarka kralj kraljica car carica knez pukovnik kapetan stric ujak " +
    "tetka " +
    "г-н г-жа господин госпожа доктор профессор президент президента премьер министр министра " +
    "премьер-министр король королева князь царь император императрица папа епископ патриарх " +
    "генерал полковник капитан майор губернатор мэр депутат сенатор канцлер судья дядя тётя " +
    "श्री श्रीमती सुश्री डॉ डॉक्टर प्रोफेसर राष्ट्रपति प्रधानमंत्री मंत्री मुख्यमंत्री राजा रानी " +
    "శ్రీ శ్రీమతి డాక్టర్ డా ప్రొఫెసర్ రాష్ట్రపతి ప్రధానమంత్రి మంత్రి ముఖ్యమంత్రి రాజు రాణి " +
    "先生 女士 小姐 太太 教授 博士 总统 總統 主席 总理 總理 首相 国王 國王 女王 皇帝 天皇 将军 將軍 部长 部長 省长 市长 市長 州长 州長 议员 議員 导演 導演 " +
    "教练 教練 爵士 主教 教宗 法官 医生 醫生 校长 校長 总裁 總裁",
  greeting:
    "dear hi hello hey hiya greetings welcome thanks thank cheers regards sincerely best kindly " +
    "yours respectfully cordially warmly bye goodbye morning afternoon evening " +
    "beste geachte hoi hallo dag goedemorgen goedemiddag goedenavond groeten groet groetjes " +
    "hoogachtend bedankt dank liefs lieve welkom doei " +
    "liebe lieber geehrte geehrter geehrtes servus moin tschüss tschüß danke grüße grüßen gruß " +
    "grüßle willkommen hochachtungsvoll herzliche herzlichen " +
    "cher chère chers chères bonjour bonsoir salut merci cordialement salutations bienvenue " +
    "bisous amicalement " +
    "estimado estimada estimados querido querida hola gracias saludos atentamente cordialmente " +
    "bienvenido bienvenida adiós buenos buenas " +
    "caro cara gentile egregio egregia ciao salve buongiorno buonasera grazie saluti cordiali " +
    "distinti benvenuto benvenuta spettabile " +
    "prezado prezada olá oi obrigado obrigada abraço abraços atenciosamente saudações bom boa " +
    "tchau " +
    "hej kære hilsen hilsener venlig tak hei kjære takk hilsninger käre kära hejsan tack " +
    "hälsningar vänliga " +
    "cześć drogi droga szanowny szanowna dzień dziękuję pozdrawiam pozdrowienia witaj witam " +
    "ahoj milý milá vážený vážená ďakujem pozdravujem pozdravom dobrý " +
    "zdravo bok ćao dragi draga poštovani poštovana hvala pozdrav " +
    "привет здравствуйте здравствуй уважаемый уважаемая дорогой дорогая спасибо уважением " +
    "नमस्ते नमस्कार प्रिय धन्यवाद हाय हेलो " +
    "నమస్కారం ప్రియమైన ధన్యవాదాలు హాయ్ హలో " +
    "你好 您好 亲爱的 親愛的 谢谢 謝謝 尊敬的",
  named:
    "name names named called nickname alias aka known signed author authors by-line contact " +
    "client customer patient tenant landlord employee applicant claimant policyholder insured " +
    "beneficiary witness holder cardholder accountholder attendee attendees participant " +
    "participants recipient sender passenger guest host student teacher user username assignee " +
    "reporter owner manager supervisor agent physician spouse husband wife daughter mother " +
    "friend colleague neighbour neighbor boss actor actress singer writer artist composer " +
    "producer player " +
    "naam voornaam achternaam genaamd heet heette bijnaam contactpersoon klant patiënt huurder " +
    "verhuurder werknemer medewerker sollicitant kandidaat verzekerde verzekeringnemer " +
    "begunstigde getuige houder deelnemer ontvanger afzender passagier gast leerling eigenaar " +
    "beheerder echtgenoot echtgenote man vrouw zoon dochter moeder vader vriend vriendin collega " +
    "buurman buurvrouw auteur schrijver zanger zangeres acteur actrice " +
    "vorname nachname familienname heißt hieß namens genannt spitzname ansprechpartner " +
    "ansprechpartnerin kunde kundin mieter mieterin vermieter mitarbeiter mitarbeiterin bewerber " +
    "kandidat versicherte zeuge inhaber teilnehmer empfänger absender schüler schülerin lehrer " +
    "besitzer ehemann ehefrau sohn tochter mutter vater freund freundin kollege kollegin nachbar " +
    "autor autorin schriftsteller sänger sängerin schauspieler schauspielerin " +
    "nom prénom appelé appelée nommé nommée surnom appelle cliente locataire propriétaire " +
    "employé employée candidat assuré bénéficiaire témoin titulaire destinataire expéditeur " +
    "élève étudiant mari femme épouse fils fille mère ami amie collègue voisin écrivain chanteur " +
    "chanteuse " +
    "nombre apellido apellidos llamado llamada llama llamo apodo contacto paciente inquilino " +
    "propietario empleado empleada candidato asegurado beneficiario testigo titular destinatario " +
    "remitente alumno alumna esposo esposa marido hijo hija madre amigo amiga colega vecino " +
    "autora escritor escritora cantante actriz " +
    "nome cognome chiamato chiamata chiama chiamo soprannome contatto paziente proprietario " +
    "dipendente assicurato testimone titolare mittente studente studentessa marito moglie figlio " +
    "figlia amico amica vicino autore autrice scrittore attore attrice regista " +
    "sobrenome chamado chamada chama chamo apelido contato proprietário funcionário funcionária " +
    "segurado beneficiário testemunha remetente aluno aluna mulher filho filha mãe pai vizinho " +
    "cantor cantora ator atriz diretor " +
    "navn fornavn efternavn etternavn kaldet hedder heter namn förnamn efternamn kallad søn " +
    "sønnen datter kone mand far mor ven dotter vän sanger sangerinde forfatter skuespiller " +
    "författare sångare " +
    "imię nazwisko nazywa klient pacjent mąż żona syn córka matka ojciec przyjaciel pisarz aktor " +
    "meno priezvisko volá zákazník manžel manželka dcéra otec priateľ spisovateľ herec " +
    "ime prezime zove klijent kupac pacijent muž žena sin kći ćerka majka otac prijatelj pisac " +
    "glumac pevač " +
    "имя фамилия отчество зовут клиент пациент муж жена сын дочь мать отец друг автор писатель " +
    "актёр певец певица режиссёр " +
    "नाम ग्राहक रोगी पति पत्नी पुत्र बेटा बेटी माता पिता लेखक अभिनेता " +
    "పేరు కస్టమర్ రోగి భర్త భార్య కొడుకు కూతురు తల్లి తండ్రి రచయిత నటుడు " +
    "叫 名叫 姓名 名字 客户 客戶 作者 演员 演員 歌手 作家 球员 球員 妻子 丈夫 儿子 兒子 女儿 女兒 父亲 父親 母亲 母親 哥哥 弟弟 妹妹 外甥 朋友 " +
    "ने जी को " +
    "people person children leader chief candidate officials spokesman spokeswoman founder star " +
    "legend striker defender scientist philosopher poet emperor general " +
    "chef sprecher sprecherin präsidentschaftskandidat gründer unternehmer dichter komponist " +
    "regisseur politiker mentor " +
    "nephew niece cousin twin sister brother bruder schwester broer zus frère soeur hermano " +
    "hermana fratello sorella irmão irmã bror syster søster brat sestra neffe " +
    "heiße heisse",
  speech:
    "said says say told tells asked asks replied replies answered wrote writes added adds " +
    "explained explains stated noted notes reported reports confirmed confirms calls phoned " +
    "emailed met meets knows thinks thought believes wants wanted needs agreed announced claimed " +
    "insisted argued suggested mentioned warned admitted denied tweeted spoke joined left won " +
    "lost scored plays played born died married lives works loves likes smiled laughed nodded " +
    "with by and who whose whom " +
    "zei zegt zegde vroeg vraagt antwoordde schreef schrijft vertelde vertelt belde belt meldde " +
    "meldt aldus volgens stelde stelt vindt denkt wil wilde woont werkt speelt speelde overleed " +
    "trouwde geboren ontmoette ondertekende door die wie " +
    "sagte sagt fragte fragt antwortete schrieb schreibt erzählte erklärte erklärt betonte " +
    "teilte meinte meint rief berichtet berichtete laut gewann spielt spielte starb wohnt " +
    "arbeitet traf mit und von wer dessen deren " +
    "dit disait demande demandait répondit répond écrit écrivait explique expliqué déclare " +
    "déclaré affirme affirmé ajoute ajouté annonce raconte selon habite travaille joue gagné né " +
    "née mort avec et par qui " +
    "dijo dice preguntó pregunta respondió responde escribió escribe explicó explica declaró " +
    "afirmó afirma añadió contó según comentó señaló aseguró ganó juega nació murió vive trabaja " +
    "quiere con y por quien cuyo " +
    "disse chiese chiede rispose risponde scrisse scrive spiegò spiega dichiarò dichiarato " +
    "affermò afferma aggiunse raccontò secondo vinse gioca nacque nato nata morì lavora vuole ed " +
    "da chi cui " +
    "diz perguntou pergunta respondeu escreveu escreve explicou declarou afirmou acrescentou " +
    "contou segundo comentou ganhou joga nasceu morreu mora trabalha quer com e quem cujo " +
    "sagde siger spurgte svarede skrev skriver forklarede fortæller ifølge mener døde født bor " +
    "vandt som sier spurte svarte forteller sade säger frågade svarade berättar enligt menar dog " +
    "född vann " +
    "powiedział powiedziała mówi zapytał odpowiedział napisał napisała dodał według twierdzi " +
    "urodził zmarł wygrał oraz " +
    "povedal povedala hovorí spýtal odpovedal napísal napísala dodal podľa tvrdí narodil zomrel " +
    "vyhral s " +
    "rekao rekla kaže pitao odgovorio napisao napisala dodao izjavila prema " +
    "tvrdi rođen umro osvojio " +
    "сказал сказала говорит спросил ответил написал написала добавил заявил заявила отметил " +
    "согласно считает родился родилась умер выиграл и с " +
    "कहा कहते बोले पूछा लिखा बताया और से " +
    "అన్నారు చెప్పారు అడిగారు రాశారు మరియు తో " +
    "说 說 称 稱 表示 认为 認為 指出 宣布 告诉 告訴 回答 问 問 和 与 與 由 被 向 对 對",
  place:
    "in at near from to toward towards into outside inside across around throughout within " +
    "town village district county state province region country capital airport station port " +
    "border visit visited visiting travel travelled traveled trip fly flight flying moved live " +
    "living located based headquartered arrive arrived destination museum university embassy " +
    "republic population municipality neighbourhood neighborhood " +
    "te naar uit bij nabij vanuit richting buiten binnen stad dorp gemeente provincie regio land " +
    "hoofdstad vliegveld luchthaven haven grens reis reizen reisde woonachtig gevestigd wonen " +
    "verhuisd bezoek vlucht universiteit wijk " +
    "nach aus bei nahe stadt dorf gemeinde landkreis kreis bundesland provinz hauptstadt " +
    "flughafen bahnhof hafen grenze reise reisen reiste wohnhaft ansässig wohnen umgezogen " +
    "besuch flug norden süden osten westen universität bezirk " +
    "à en dans près vers depuis chez ville commune département région pays capitale aéroport " +
    "gare frontière voyage voyager habiter situé située basé basée visite vol nord sud est ouest " +
    "fleuve rivière lac montagne université quartier " +
    "desde hacia hasta cerca ciudad pueblo municipio provincia región país aeropuerto estación " +
    "puerto frontera viaje viajar viajó vivir ubicado ubicada situado situada visita vuelo norte " +
    "sur este oeste costa universidad barrio " +
    "a ad presso verso città paese comune regione aeroporto stazione porto confine viaggio " +
    "viaggiare vivere situato situata volo ovest montagna università quartiere " +
    "em no na nos nas para perto até cidade vila município província região estado estação " +
    "fronteira viagem viajou morar localizado localizada sediada visitar voo sul leste rio " +
    "montanha praia universidade " +
    "i til fra ved nær mod byen landsby kommune amt hovedstad lufthavn flyplass flygplats grænse " +
    "rejse resa bosat ligger besøg syd sør øst öst vest väst ø øy ö flod elv älv sø sjø sjö " +
    "bjerg fjell kyst universitet från till nära vid staden " +
    "w we do z ze od pod koło miasto miasta miejscowość wieś gmina powiat województwo kraj " +
    "stolica lotnisko dworzec granica podróż północ południe wschód zachód wyspa rzeka jezioro " +
    "góra uniwersytet " +
    "v vo zo pri mesto meste obec okres krajina hlavné letisko stanica hranica sever juh " +
    "východ západ ostrov rieka jazero vrch univerzita " +
    "u iz kod blizu grad gradu grada općina opština selo županija regija zemlja država glavni " +
    "aerodrom zračna luka putovanje sjever jug istok zapad otok ostrvo rijeka reka jezero " +
    "planina univerzitet sveučilište " +
    "в во из на под до около город города городе село деревня район область края край регион " +
    "страна столица аэропорт вокзал граница север юг восток запад остров река озеро гора " +
    "университет " +
    "में शहर गाँव जिला राज्य देश राजधानी " +
    "లో నగరం గ్రామం జిల్లా రాష్ట్రం దేశం రాజధాని " +
    "在 于 於 位于 位於 来自 來自 前往 到 至 从 從 往 抵达 抵達 移居 居住 住 访问 訪問 返回 出生 城市 省 市 县 縣 区 區 镇 鎮 乡 鄉 村 国 國 州 岛 島 " +
    "河 湖 山 北部 南部 东部 東部 西部 首都 机场 機場 车站 車站 大学 大學 地区 地區 " +
    "sa so ka ku nad " +
    "via " +
    "al allo alla agli alle all dal dallo dalla dai dagli dalle dall nel nello nella nei negli " +
    "nelle nell sullo sulla sui sugli sulle sull au aux ao aos às num numa pelo pela pelos pelas " +
    "im am vom zum zur beim ins ans del dello della dei degli delle dell",
  company:
    "inc incorporated ltd limited llc llp plc corp corporation co company companies group " +
    "holding holdings partners associates bank insurance airlines airways motors industries " +
    "international foundation institute institution association society federation union league " +
    "club team council committee commission agency department ministry bureau board authority " +
    "services service solutions systems technologies technology software labs laboratories " +
    "consulting ventures media press news times journal magazine gazette herald tribune post " +
    "daily weekly review radio tv television channel records studios entertainment pictures " +
    "hospital clinic college school academy church police army party congress parliament " +
    "senate band orchestra festival store shop hotel restaurant " +
    "bv nv vof stichting vereniging bedrijf groep verzekeringen verzekering maatschappij " +
    "ministerie gemeenteraad raad partij politie rechtbank ziekenhuis hogeschool krant omroep " +
    "winkel bond ploeg elftal kerk " +
    "gmbh ag kg ohg ev eg gesellschaft versicherung versicherungen gruppe stiftung verein " +
    "verband verlag bundesliga ministerium partei polizei gericht krankenhaus klinik schule " +
    "zeitung firma werke behörde rat mannschaft kirche " +
    "sarl sas sasu eurl société compagnie groupe banque assurance assurances fondation syndicat " +
    "ministère parti tribunal hôpital école lycée équipe église conseil entreprise " +
    "sl srl compañía empresa grupo banco seguros fundación asociación sociedad ministerio " +
    "partido policía escuela colegio periódico diario equipo iglesia consejo sindicato " +
    "spa snc sapa società azienda gruppo banca assicurazioni fondazione associazione ministero " +
    "partito polizia tribunale ospedale scuola liceo giornale squadra chiesa consiglio sindacato " +
    "impresa " +
    "ltda eireli companhia associação fundação sociedade ministério polícia escola colégio " +
    "jornal equipe time igreja conselho " +
    "aps asa ab oy selskab selskabet aktieselskab forening foreningen partiet politiet sygehus " +
    "sykehus sjukhus skole skola avis avisen tidning bolag bolaget företag klubb klub laget " +
    "ministeriet " +
    "sp zoo spółka grupa fundacja stowarzyszenie partia policja szpital szkoła gazeta drużyna " +
    "ministerstwo kościół " +
    "sro spol spoločnosť skupina nadácia združenie strana nemocnica škola noviny tím " +
    "ministerstvo cirkev " +
    "doo dd preduzeće tvrtka kompanija fondacija udruženje udruga stranka policija bolnica " +
    "novine ministarstvo crkva " +
    "ооо оао зао пао ао компания группа банк фонд ассоциация партия полиция больница школа " +
    "газета журнал клуб команда министерство церковь " +
    "कंपनी बैंक समूह विभाग मंत्रालय अस्पताल स्कूल पार्टी " +
    "కంపెనీ బ్యాంక్ శాఖ ఆసుపత్రి పాఠశాల పార్టీ " +
    "公司 集团 集團 银行 銀行 协会 協會 政府 党 黨 队 隊 俱乐部 俱樂部 医院 醫院 学校 學校 学院 學院 报 報 委员会 委員會 法院",
  calendar:
    "monday tuesday wednesday thursday friday saturday sunday mon tue tues wed thu thur thurs " +
    "fri sat sun january february march july september october november " +
    "december feb apr jun jul aug sep sept oct nov dec christmas easter halloween " +
    "thanksgiving ramadan eid diwali hanukkah passover xmas " +
    "maandag dinsdag woensdag donderdag vrijdag zaterdag zondag januari februari maart mei juni " +
    "juli augustus oktober kerst kerstmis pasen pinksteren sinterklaas koningsdag okt " +
    "montag dienstag mittwoch donnerstag freitag samstag sonnabend sonntag januar jänner februar " +
    "märz dezember weihnachten ostern pfingsten neujahr " +
    "lundi mardi mercredi jeudi vendredi samedi dimanche janvier février mars juin juillet " +
    "août septembre octobre novembre décembre pâques toussaint pentecôte " +
    "lunes martes miércoles jueves viernes sábado enero febrero marzo abril mayo junio " +
    "agosto septiembre octubre noviembre diciembre navidad pascua " +
    "lunedì martedì mercoledì giovedì venerdì sabato gennaio febbraio aprile maggio " +
    "giugno luglio settembre ottobre dicembre ferragosto capodanno " +
    "segunda-feira terça-feira quarta-feira quinta-feira sexta-feira segunda terça quarta " +
    "sexta janeiro fevereiro março maio junho julho setembro outubro novembro dezembro natal " +
    "páscoa carnaval " +
    "mandag tirsdag onsdag torsdag fredag lørdag søndag måndag tisdag lördag söndag marts påske " +
    "påsk midsommar " +
    "poniedziałek wtorek środa czwartek piątek sobota niedziela stycznia lutego marca kwietnia " +
    "czerwca lipca sierpnia września października listopada grudnia styczeń luty marzec " +
    "kwiecień czerwiec lipiec sierpień wrzesień październik listopad grudzień " +
    "pondelok utorok streda štvrtok piatok nedeľa január február marec apríl máj jún júl október " +
    "januára februára apríla mája júna júla septembra októbra novembra decembra " +
    "ponedjeljak ponedeljak utorak srijeda sreda četvrtak petak subota nedjelja nedelja siječanj " +
    "veljača ožujak travanj svibanj lipanj srpanj kolovoz rujan studeni prosinac avgust " +
    "septembar oktobar novembar decembar siječnja veljače ožujka travnja svibnja lipnja srpnja " +
    "kolovoza rujna studenog prosinca " +
    "понедельник вторник среда четверг пятница суббота воскресенье января февраля марта апреля " +
    "мая июня июля августа сентября октября ноября декабря январь февраль март апрель май июнь " +
    "июль август сентябрь октябрь ноябрь декабрь рождество пасха " +
    "सोमवार मंगलवार बुधवार गुरुवार शुक्रवार शनिवार रविवार जनवरी फरवरी मार्च अप्रैल मई जून जुलाई " +
    "अगस्त सितंबर अक्टूबर नवंबर दिसंबर दिवाली होली " +
    "సోమవారం మంగళవారం బుధవారం గురువారం శుక్రవారం శనివారం ఆదివారం జనవరి ఫిబ్రవరి మార్చి ఏప్రిల్ " +
    "మే జూన్ జూలై ఆగస్టు సెప్టెంబర్ అక్టోబర్ నవంబర్ డిసెంబర్ " +
    "星期一 星期二 星期三 星期四 星期五 星期六 星期日 月 日 年 " +
    "mai " +
    "april may june august natale noël silvester pasqua " +
    "jan domingo julio avril",
  term:
    "english dutch french spanish italian portuguese danish norwegian swedish polish " +
    "slovak czech serbian croatian russian ukrainian hindi telugu tamil bengali urdu punjabi " +
    "arabic hebrew turkish persian chinese mandarin cantonese japanese korean vietnamese thai " +
    "indonesian malay greek latin hungarian romanian bulgarian finnish american british irish " +
    "scottish welsh canadian mexican brazilian argentine australian european asian african " +
    "indian pakistani israeli palestinian iranian iraqi egyptian swiss austrian belgian " +
    "catholic protestant muslim islamic jewish buddhist hindu ancient democratic " +
    "republican liberal conservative socialist communist " +
    "nederlands nederlandse engels engelse duits duitse franse spaans spaanse italiaans " +
    "belgische vlaams vlaamse amerikaanse russisch russische europese turkse marokkaanse " +
    "deutsch deutsche deutscher deutschen englisch englische französisch französische spanisch " +
    "italienisch niederländisch amerikanische amerikaner europäische türkische chinesische " +
    "schweizer österreichische bayerische " +
    "français française anglais anglaise allemand allemande espagnol espagnole italien italienne " +
    "américain américaine russe européen européenne chinois " +
    "español española inglés inglesa francés francesa alemán alemana italiano italiana portugués " +
    "estadounidense americano americana europeo europea ruso rusa mexicano argentino catalán " +
    "inglese francese tedesco tedesca spagnolo spagnola americani russo russa cinese " +
    "português portuguesa brasileiro brasileira inglês francês alemão espanhol japonês europeu " +
    "europeia " +
    "dansk danske norsk norske svensk svenska tysk tyske engelsk engelske engelska amerikansk " +
    "amerikanske russisk europæiske " +
    "polski polska polskie niemiecki angielski amerykański rosyjski slovenský slovenská nemecký " +
    "americký srpski srpska hrvatski hrvatska njemački nemački američki američke ruski evropski " +
    "русский российский российской немецкий американский английский " +
    "python java javascript typescript rust golang kotlin swift scala perl php haskell " +
    "matlab sql mysql postgresql postgres mongodb redis sqlite oracle html css json xml " +
    "yaml csv pdf api apis sdk url http https rest graphql grpc docker kubernetes linux unix " +
    "ubuntu debian windows macos android ios git github gitlab node nodejs react angular vue " +
    "django flask spring laravel pandas numpy tensorflow pytorch keras excel word powerpoint " +
    "outlook office chrome firefox safari google microsoft apple amazon facebook meta twitter " +
    "instagram youtube linkedin whatsapp tiktok netflix spotify uber airbnb paypal ebay " +
    "wikipedia reddit openai chatgpt gpt gemini mistral copilot cortana " +
    "tesla nvidia intel amd ibm samsung sony nokia iphone ipad macbook playstation xbox nintendo " +
    "bitcoin ethereum blockchain bluetooth wifi internet web cloud server database algorithm " +
    "function class method object string integer array list boolean token tokens prompt model " +
    "assistant tool query response request error status system input output true false null none " +
    "ai ml llm nlp gps usb cpu gpu " +
    "नेपाली हिंदी अंग्रेजी भारतीय తెలుగు ఇంగ్లీష్ భారతీయ " +
    "中文 英文 英语 英語 中国人 美国人 日语 日語 法语 法語 德语 德語 " +
    "german frans ruby claude siri alexa",
  article:
    "the an this that these those its our their some any each every another such " +
    "het een deze dat mijn jouw uw zijn haar hun ons onze geen elk ieder iedere " +
    "der das den dem ein eine einen einem einer eines dieser diese dieses diesen diesem mein " +
    "meine dein deine sein seine ihr ihre unser unsere kein keine jeder jede jedes " +
    "le la les l un une ce cet cette ces ma mes ton ta tes ses notre votre vos leur leurs chaque " +
    "tout toute tous toutes " +
    "el los las lo unos unas una esta estos estas ese esa mi mis tu tus su sus nuestro " +
    "nuestra cada todo toda todos todas " +
    "il gli uno " +
    "questo questa questi queste quel quella mio tuo tua suo sua nostro nostra ogni tutto " +
    "tutta tutti tutte " +
    "as um uma uns umas dos esse essa aquele aquela meu minha teu nosso nossa " +
    "det ett denne dette denna detta dessa mitt hendes sit deres vores " +
    "ten ci tego tej tych mój moja twój jego jej ich każdy " +
    "tento táto toto tieto môj tvoj jeho každý " +
    "ovaj ova ovo ovi taj moj njegov njezin njen njihov svaki " +
    "этот эта это эти тот та мой моя твой его её их наш каждый " +
    "यह वह एक ये इस उस मेरा मेरी आपका " +
    "ఈ ఆ ఒక నా మీ " +
    "这 這 那 该 該 一个 一個 其 他 她 它 我 你 他们 他們 的 " +
    "elke mia hans ove",
  street:
    "street road rd avenue ave av boulevard blvd lane ln drive ct square sq place pl terrace " +
    "parkway pkwy highway hwy route way alley crescent close circle cir trail bridge gate row " +
    "mews quay wharf building tower house suite apt apartment floor block unit room plaza center " +
    "centre estate garden gardens hill hills heights grove field creek springs ridge forest wood " +
    "woods view shore harbor harbour point cape canyon ne nw se sw " +
    "straat laan weg plein kade gracht dijk singel dreef hof steeg pad plantsoen baan brug poort " +
    "huis gebouw flat toren verdieping postbus " +
    "straße strasse str platz allee gasse ring ufer damm chaussee brücke tor markt haus gebäude " +
    "turm stock postfach " +
    "rue chemin impasse allée quai cours passage pont porte bâtiment étage résidence immeuble " +
    "tour cedex " +
    "calle avenida avda carrera paseo camino carretera travesía puente puerta edificio " +
    "piso torre urbanización " +
    "viale piazza piazzale corso vicolo largo strada lungomare ponte porta palazzo piano borgo " +
    "rua travessa alameda praça rodovia estrada ladeira edifício andar apartamento bloco jardim " +
    "parque " +
    "gade vej allé plads torv vei veien gata gatan väg vägen torg plass ulica ul aleja plac " +
    "osiedle rondo most námestie trg bulevar улица ул проспект площадь переулок шоссе дом मार्ग " +
    "रोड नगर రోడ్డు వీధి నగర్ " +
    "路 街 大道 巷 弄 号 號 楼 樓 桥 橋 广场 廣場 " +
    "beach bay valley coast mount mountain mountains lake river rivers island islands " +
    "north south east west northern southern eastern western upper lower " +
    "eiland rivier meer berg kust noord zuid oost insel fluss see küste isla río lago monte " +
    "montaña isola fiume île mont ilha " +
    "san santa santo são saint sainte sankt sint st city " +
    "kingdom principality ocean sea gulf delta falls " +
    "downtown uptown midtown " +
    "states " +
    "court drove parade embankment expressway freeway turnpike causeway wynd croft broadway " +
    "junction loop esplanade sentier ruelle venelle montée promenade parvis hameau lotissement " +
    "traverse voie cité faubourg côte galerie carrefour glorieta rambla callejón cuesta pasaje " +
    "calzada polígono plazuela costanilla autopista autovía vía cañada sendero muelle " +
    "prolongación diagonal malecón barriada piazzetta salita discesa vico fondamenta traversa " +
    "galleria frazione località contrada rione circonvallazione rampa scalinata campo " +
    "lungotevere lungarno lungolago passeggiata sentiero statale calçada beco viela praceta " +
    "rotunda bairro quinta cais setor loteamento marginal azinhaga conjunto urbanização sítio " +
    "torvet kaj strædet pladsen vænge gaten veg vegen plassen torget brygge bakken svingen smau " +
    "gränd allén platsen esplanaden kajen backen promenaden aleje rynek szosa skwer wybrzeże " +
    "pasaż cesta trieda nábrežie nám námestí avenija obala prolaz šetalište naselje stube riva " +
    "kej venac bulevara bb проспекте просп пр пер пл наб набережная бульвар бул проезд тупик " +
    "аллея тракт микрорайон мкр квартал площади улице шоссейная vaart sluis kanaal oever buurt " +
    "steiger steig stieg stiege steg pfad anger siedlung zeile kai graben reihe",
};

/** The start of a surname that holds a second capital inside, so it is no camel case word. */
export const INNER_CAPITAL_STARTS: readonly string[] =
  "Mc Mac Fitz De Di Da Du La Le Van Von Del O D L".split(" ");

/** Words in a JSON key that say its value is a person, singular, in small letters. */
export const PERSON_KEY_WORDS: readonly string[] = (
  "name firstname lastname surname fullname middlename nickname username displayname givenname " +
  "familyname forename person people author owner user customer client contact sender " +
  "recipient employee patient passenger guest attendee participant member student teacher " +
  "doctor manager assignee reporter creator speaker artist actor director player driver host " +
  "holder cardholder applicant candidate tenant beneficiary signer voornaam achternaam naam " +
  "klant vorname nachname kunde prenom nom nombre apellido cliente nome cognome sobrenome"
).split(" ");

/** Parts of a JSON key that say its value is a place, in small letters. */
export const PLACE_KEY_WORDS: readonly string[] = (
  "city town village country state province region county district location place address " +
  "street destination origin departure arrival airport hometown residence venue territory " +
  "municipality nationality birthplace area from to stad plaats land adres straat stadt ort " +
  "adresse ville pays ciudad pais direccion citta paese indirizzo cidade endereco"
).split(" ");

/** What stands before the apostrophe of a contraction, in small letters. */
export const CONTRACTED_WORDS: readonly string[] = (
  "i you he she it we they who what where when how why that this there here let ain aren can " +
  "couldn didn doesn don hadn hasn haven isn mustn needn shan shouldn wasn weren won wouldn y " +
  "o ma c d j l m n s t qu jusqu lorsqu puisqu quelqu aujourd dell nell all sull dall un quest " +
  "dov com anch"
).split(" ");

/** Forms of "to be" that stand between a word of SELF_WORDS and a name, in small letters. */
export const BE_WORDS: readonly string[] = (
  "am is are was be been 'm 's 're ben bent zijn bin ist sind war suis est sont étais soy es " +
  "son era sono è sou é são er är jestem jest som je sam jesam हूँ है"
).split(" ");

/** Words with which somebody says who they are or who is there, in small letters. */
export const SELF_WORDS: readonly string[] = (
  "i i'm im my it it's this that here he she who ik dit hier het ich das es je j'ai c'est ici " +
  "il elle voici yo este esta aquí él ella io questo questa qui lui lei eu aqui ele ela jeg " +
  "det dette jag detta ja to som ovo я это मैं यह నేను"
).split(" ");

/** What joins two parts of a name of a person or a place, with a space on both sides. */
export const JOINING_WORDS: readonly string[] = (
  "van, van de, van der, van den, van het, van 't, de, de la, de las, de los, den, der, del, " +
  "della, dello, dei, degli, di, da, das, do, dos, du, des, la, le, von, von der, vom, zu, " +
  "zur, und zu, ter, ten, te, bin, ibn, bint, al, el, af, av, y, e, i, of, of the, upon, on, " +
  "in, am, an der, a, aan den, aan de, op den, op, sur, en, sous, las, los, 't, abu, abou, " +
  "ben, ould, san, dal, vande"
).split(", ");

/** What joins two parts of a place name, with a hyphen on both sides. */
export const HYPHENATED_JOINING_WORDS: readonly string[] = (
  "sur sous en de du des la le les lès aux au et upon on in the by under an am der ob aan op " +
  "bij del di da do das dos y na nad pod a"
).split(" ");

/** How a street name written as one word ends, any case. */
export const STREET_ENDINGS: readonly string[] = (
  "straat laan weg plein kade gracht dijk singel dreef steeg plantsoen hof baan pad straße " +
  "strasse str platz allee gasse ufer damm chaussee ring gade vej vejen gate gata gatan vägen " +
  "veien gränd torg plads stræde"
).split(" ");
