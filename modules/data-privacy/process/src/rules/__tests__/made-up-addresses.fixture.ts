/**
 * Made-up addresses in every language of the cue words: 40 per language, each a street put into
 * a sentence with a town ({S} and {T}). `near` marks a place after a small word with ‹ and ›,
 * `plain` has the same words without one. Even entries are for tuning, odd ones for the check.
 */
export type AddressBook = Readonly<{
  language: string;
  streets: readonly string[];
  towns: readonly string[];
  frames: readonly string[];
  near: readonly string[];
  plain: readonly string[];
}>;

const listOf = (text: string): string[] => text.trim().split(/\|\s*/);

export const ADDRESS_BOOKS: readonly AddressBook[] = [
  {
    language: "English",
    streets: listOf(`
      Marlow Street|Quarry Lane|Thistle Court|Old Kiln Road|Pemberley Drive|Tansy Avenue|
      Fernhollow Way|Corbel Crescent|Wharfside Row|Bramblegate Terrace|Hickory Bend Trail|
      Saltmarsh Close|Juniper Mews|Foxglove Boulevard|North Harrier Road|Collier's Yard|
      Tinder Hill Road|Windlass Place|Larkspur Circle|Upper Dunmore Street|Penhallow Square|
      Ashcombe Gardens|Millrace Parkway|Stonecutter Alley|Heron Quay|Copperbeech Grove|
      East Farrow Street|Gullwing Drive|Orchard Rise|Barley Mow Lane|Selwick Road|Tamarack Loop|
      Beacon View|Rookery Walk|Dunlin Path|Cinder Ford Road|West Pinder Avenue|Lantern Street|
      Maplewood Heights|Chandler Court
    `),
    towns: listOf(`
      Ashby Marsh|Port Ellery|Wexcombe|Corran Falls|Little Harrowden|Dunmere|Sutton Vale|
      Brackenford|Lower Pellam|Haverley|Eastwick Bay|Tarnbrook|Millport|Granby|St Osric|Kelsoe|
      Norwood Springs|Oakhampton|Fairhaven|Redmire|Stockwell Green|Larne|Hexham|Truro|Galway|Boise|
      Dunedin|Geelong|Halifax|Selby|Whitby|Duluth|Macon|Wichita|Ballarat|Moose Jaw|Tralee|Oban|
      Kendal|Yuma
    `),
    frames: listOf(`
      Please send it to 14 {S}, {T}.|We moved from 220 {S} in {T} last year.|
      The parcel is at 7 {S}, near {T}.|She lives on {S} in {T}.|Address: 91 {S}, {T}|
      The office at 305 {S}, {T} is closed.|Meet me on the corner of {S}, {T}.|
      Our shop is located at 48 {S}, {T}.
    `),
    near: listOf(`
      They drove across the ‹Harrow Downs›.|We walked along the ‹Tarn Valley›.|
      She was born in the ‹Outer Skerries›.|A storm hit the ‹Gulf of Ferrin›.|
      He sailed around the ‹Cape of Torrow›.|Trade with the ‹Lowmark Islands› grew.|
      They came from the ‹Isle of Brannoch›.|He spent the winter in the ‹Hebrides›.|
      The road through the ‹Pennines› is shut.|People from the ‹Midlands› know it.
    `),
    plain: listOf(`
      The way to fix it is easy.|Drive the change through this week.|Court is in session at nine.|
      We have a long road ahead of us.|Place your order before noon.|Row 14 of the table is empty.|
      A square number is a product.|Close the window, please.|The Way forward is clear.|
      Block 12 users from the list.|There is no route to the host.|
      The street was quiet that night.|Gate the feature behind a flag.|
      Our Circle of friends is small.|We walk to work.|Run this in the terminal.|
      Please view the file at line 30.|Path not found.|The house is for sale.|
      Turn north at the lights.
    `),
  },
  {
    language: "Dutch",
    streets: listOf(`
      Kerkstraat|Molenweg|Laan van Oldenhove|Prinses Beatrixlaan|Dorpsplein|Oude Gracht|
      Nieuwe Kade|Burgemeester Terpstrastraat|Plein 1953|Achter de Kerk|Zandvoortse Dreef|
      Hoge Rijndijk|Korte Hofsteeg|Op de Brink|Aan de Poel|Lange Vijverberg|Singel|Stationsweg|
      Vossenpad|Markt|Korenbloemhof|Meester Dekkerstraat|Het Hoogt|Grote Markt|Westeinde|
      De Wetering|Industrieweg|Jan van Galenplantsoen|Buitenveldselaan|Kleine Berg|Sint Jansbaan|
      Haven Noordzijde|Rietveldkade|Zuiderpark|Weg naar Rhijnauwen|Tuinderslaan|Kanaal Oostzijde|
      Bosrand|Weversteeg|Heuvelring
    `),
    towns: listOf(`
      Oudermeer|Zandwijk|Nieuwerbrug|Hoogveen|Kloosterhaar|Vlietdam|Maarheeze|Rijpwetering|
      Terwolde|Westerbeek|Sint Annen|Broekhuizen|Ouddorp|Dalfsen|Wijhe|Goor|Zwolle|Breda|Assen|
      Tiel|Hoorn|Sneek|Venlo|Gouda|Meppel|Ede|Weesp|Hulst|Grave|Buren|Lochem|Delden|Bolsward|
      Culemborg|Naarden|Oss|Heusden|Kampen|Wezep|Elst
    `),
    frames: listOf(`
      Ik woon aan de {S} 14 in {T}.|Bezorgadres: {S} 8, 3521 AB {T}|
      Het pakket ligt op de {S} 27 te {T}.|Wij zijn verhuisd naar {S} 103 in {T}.|
      Ons kantoor zit in de {S} 5, {T}.|U vindt ons op {S} 66 bij {T}.|
      Er was brand in de {S} in {T}.|Stuur het naar {S} 12b, {T}.
    `),
    near: listOf(`
      Hij komt uit de ‹Ooijvliet›.|Zij wonen op de ‹Zuidhorne›.|We fietsten door het ‹Vlietland›.|
      Een huis aan het ‹Zoutmeer›.|Ze werkt in het ‹Rijnmondgebied›.|Vakantie op de ‹Veluwe›.|
      Wandelen langs de ‹Dommel›.|Zij ging naar de ‹Achterhoek›.|Hij voer over het ‹Haringvliet›.|
      Boeren uit het ‹Westland› klagen.
    `),
    plain: listOf(`
      Op weg naar huis belde hij.|Dat is van de baan.|De markt is rustig vandaag.|
      Hij ging op pad met een plan.|Dit plein is leeg.|Het hof besliste anders.|
      De laan was donker.|Weg met die regel.|Kan dit in de haven worden geregeld?|
      Achter de schermen gebeurt veel.|Aan de slag dan maar.|In het park speelt muziek.|
      Op de helft stopten we.|De ring past niet meer.|Een lange weg te gaan.|Het Park is dicht.|
      Wij staan langs de kant.|De brug is open.|Dit pad bestaat niet.|Zij werkt aan de tekst.
    `),
  },
  {
    language: "German",
    streets: listOf(`
      Lindenstraße|Am Mühlbach|An der Alten Post|Straße des Friedens|Goethestraße|Hintere Gasse|
      Zum Birkenhof|Auf dem Hügel|Im Winkel|Kaiser-Ludwig-Allee|Platz der Einheit|
      Unter den Kastanien|Rosenweg|Schulstr.|Neuer Markt|Beim Rathaus|Karl-Thieme-Ring|
      Alte Landstraße|Obere Hauptstraße|Weg am Weinberg|Brunnenplatz|Vor dem Tor|In den Wiesen|
      Hafenufer|Sankt-Anna-Platz|Allee am Schloss|Steinerner Steg|An den Eichen|Zur Schleuse|
      Kirchgasse|Untere Bachgasse|Lange Reihe|Am Alten Hafen|Marktplatz|Eschenallee|
      Hinter der Mauer|Promenade am See|Gewerbepark Süd|Bahnhofsvorplatz|Ringstraße
    `),
    towns: listOf(`
      Oberweiler|Altenfeld|Neudorf|Bad Hollern|Kirchwalde|Steinbrück|Mittelhausen|Seefelden|
      Waldkirch|Grünau|Rotenbach|Sankt Veit|Hohenstedt|Lindau|Celle|Passau|Jena|Gera|Hamm|Fulda|
      Speyer|Trier|Husum|Bregenz|Wels|Olten|Zug|Chur|Worms|Emden|Ulm|Aalen|Pirna|Gotha|Melle|
      Verden|Soest|Peine|Lienz|Thun
    `),
    frames: listOf(`
      Ich wohne {S} 14 in {T}.|Anschrift: {S} 8, 70173 {T}|Das Paket liegt in der {S} 27 in {T}.|
      Wir sind nach {T} gezogen, {S} 103.|Unser Büro ist in {T}, {S} 5.|
      Sie finden uns {S} 66 bei {T}.|Senden Sie es bitte an {S} 12a, {T}.|
      Treffpunkt ist {S} 3 in {T}.
    `),
    near: listOf(`
      Er kommt aus der ‹Hallersenke›.|Wir wanderten durch den ‹Kellerforst›.|
      Ein Haus am ‹Tegernfließ›.|Urlaub im ‹Weserland›.|Sie wohnt in der ‹Lausitz›.|
      Er fuhr zum ‹Brocken›.|Nebel über dem ‹Bodensee›.|Zurück vom ‹Harz› kam er müde.|
      Wir fuhren ins ‹Allgäu›.|Kühe auf der ‹Schwäbischen Alb›.
    `),
    plain: listOf(`
      Auf dem Weg nach Hause rief er an.|Im Gang ist es dunkel.|Der Platz reicht nicht.|
      Am Ende zählt das Ergebnis.|Im Rahmen der Prüfung fiel das auf.|Zum Glück war er da.|
      An der Lösung wird gearbeitet.|In den Ferien ist zu.|Vor dem Start bitte lesen.|
      Der Markt ist ruhig.|Unter den Bedingungen geht es nicht.|Zur Sicherheit gibt es ein Backup.|
      Auf dem Bild sieht man ein Boot.|Am Montag beginnt der Kurs.|Im Park spielen Kinder.|
      Der Ring ist verloren.|Beim Kochen hilft Geduld.|Die Straße war leer.|
      Hinter der Idee steckt Arbeit.|Das Tor fiel spät.
    `),
  },
  {
    language: "French",
    streets: listOf(`
      rue des Tilleuls|avenue Jean Mercadier|boulevard de la Liberté|place du Marché|
      chemin des Vignes|impasse du Moulin|allée des Peupliers|quai Saint-Michel|route de Vaugirard|
      cours Lafontaine|passage du Commerce|square Émile Rouvière|rue Pasteur|sentier du Lavoir|
      faubourg Saint-Rémy|ruelle des Orfèvres|esplanade de l'Horloge|villa des Glycines|
      rond-point des Acacias|montée du Château|venelle du Puits|promenade des Remparts|
      rue de l'Abbé Fournel|avenue du Général Morand|bd Gambetta|résidence Les Cèdres|
      lotissement Le Clos Fleuri|chaussée d'Antin|côte de la Justice|traverse des Pins|
      rue Sainte-Barbe|voie Romaine|hameau de Kerlann|lieu-dit La Garenne|parvis Notre-Dame|
      zone artisanale du Pré|mail des Charmes|rue Haute|porte de Bagneux|av. Victor Lenoir
    `),
    towns: listOf(`
      Saint-Aubin|Villeneuve|Montclar|Beaurepaire|Kerlouan|La Rivière|Castelnau|Fontenay|
      Le Plessis|Rochebrune|Vaucourt|Marsac|Bellegarde|Reims|Angers|Tours|Dole|Sète|Agen|Laval|
      Niort|Vichy|Cholet|Namur|Mons|Sion|Nyon|Gap|Digne|Tulle|Rodez|Albi|Auch|Dax|Foix|Mende|
      Privas|Vesoul|Épinal|Lannion
    `),
    frames: listOf(`
      J'habite 14 {S} à {T}.|Adresse : 8, {S}, 31000 {T}|Le colis est au 27 {S}, {T}.|
      Nous avons déménagé {S} à {T}.|Nos bureaux sont situés 5 {S}, {T}.|
      Rendez-vous {S}, près de {T}.|Merci de l'envoyer au 12 bis {S}, {T}.|
      Un incendie a eu lieu {S} à {T}.
    `),
    near: listOf(`
      Il vient du ‹Vercourt›.|Elle vit dans la ‹Drômeraie›.|Une maison au ‹Lavandou›.|
      Vacances aux ‹Sablières›.|Des vins de l'‹Hérault›.|Ils partent en ‹Lozère›.|
      Un vol depuis les ‹Antilles›.|Le train pour la ‹Bretagne› part.|Il neige dans les ‹Vosges›.|
      Un village de la ‹Creuse›.
    `),
    plain: listOf(`
      Le cours commence à midi.|La place manque ici.|En cours de route, il a changé.|
      Au passage, merci pour hier.|La voie est libre.|Il est sur le bon chemin.|
      La porte est fermée.|Cette route est longue.|Mise en place du serveur.|La rue était vide.|
      Une impasse dans les discussions.|Le quai est inondé.|Sur place, tout va bien.|
      Il a pris la fuite.|Le Cours de cuisine est complet.|Dans les faits, rien ne change.|
      Aux dernières nouvelles, tout va.|Du coup, on attend.|L'allée est propre.|
      Un square plein d'enfants.
    `),
  },
  {
    language: "Spanish",
    streets: listOf(`
      calle de los Olivos|avenida de la Constitución|plaza Mayor|paseo del Prado Viejo|carrera 45|
      camino de la Ermita|carretera de Burgos|ronda de Valencia|travesía del Molino|
      callejón del Agua|glorieta de Quevedo|C/ San Isidro|Avda. Reyes Católicos|
      calle Méndez Pelayo|rambla del Carmen|cuesta de Santo Domingo|pasaje Lodares|
      bulevar Benito Pérez|calzada de Tlalpan|calle Real|urbanización Los Almendros|
      polígono El Sequero|plazuela del Conde|costanilla de los Ángeles|autopista del Sol|
      vía Augusta|cañada Real|barrio La Estrella|colonia Roma Norte|sendero de los Pinos|
      alameda de Hércules|calle Doctor Fleming|privada Las Flores|cerrada de Juárez|
      muelle de Levante|calle Nueva|avenida Libertador|paseo Colón|prolongación Hidalgo|
      diagonal Las Torres
    `),
    towns: listOf(`
      Villarejo|San Millán|Torrealta|Valdeolmos|Puebla del Río|Castrillo|Montealegre|Fuentelsaz|
      Santa Clara|Alcorisa|Navalmoral|Las Lomas|Cuenca|Soria|Lugo|Huelva|Jaca|Ronda|Zamora|Teruel|
      Tacna|Salta|Oruro|Loja|Cusco|Durango|Mérida|León|Toluca|Celaya|Neiva|Tunja|Maipú|Osorno|
      Colima|Tepic|Xalapa|Baeza|Lorca|Elda
    `),
    frames: listOf(`
      Vivo en la {S} 14, en {T}.|Dirección: {S}, 8, 28013 {T}|El paquete está en {S} n.º 27, {T}.|
      Nos mudamos a {S} 103, {T}.|La oficina está en {S} 5, {T}.|Nos vemos en {S}, cerca de {T}.|
      Hubo un incendio en la {S} de {T}.|Envíelo a {S} 12, 2.º B, {T}.
    `),
    near: listOf(`
      Viene de la ‹Alpujarrera›.|Una casa en el ‹Bajo Turia›.|Vinos de los ‹Arribes›.|
      Fueron al ‹Maestrazgo›.|Trabaja en las ‹Hurdes›.|El tren sale hacia la ‹Mancha›.|
      Lluvia en los ‹Pirineos›.|Regresó del ‹Chaco›.|Turismo por la ‹Patagonia›.|
      Nació en el ‹Bierzo›.
    `),
    plain: listOf(`
      El curso está en marcha.|No hay vía de escape.|En camino a casa llamó.|La plaza está vacía.|
      Es la calle más larga.|Hizo carrera en la empresa.|Un paseo por el parque.|
      Por vía aérea llega antes.|La ronda termina hoy.|El camino es largo.|
      Colonia para hombre en oferta.|La carretera está cortada.|Una cuesta muy dura.|
      En la práctica no funciona.|Al final todo salió bien.|Las torres de datos fallan.|
      Del resto me ocupo yo.|Pasaje de avión agotado.|Privada o pública, da igual.|
      El muelle está roto.
    `),
  },
  {
    language: "Italian",
    streets: listOf(`
      via Garibaldi|viale dei Mille|piazza della Repubblica|corso Vittorio Alfieri|
      vicolo del Forno|largo Bonaventura|strada Provinciale|lungomare Caboto|piazzale Loreto|
      via dell'Artigiano|contrada San Biagio|località Le Querce|via San Rocco|salita della Chiesa|
      borgo Pinti|calle del Traghetto|fondamenta Nuove|traversa Mercadante|lungotevere Testaccio|
      via Monte Nero|galleria Umberto|via XX Settembre|frazione Collalto|passaggio Duomo|
      p.zza Dante|v.le Marconi|c.so Cavour|via Aldo Moretti|rione Sanità|circonvallazione Ostiense|
      discesa del Porto|via De Amicis|lungarno Corsini|vico Lungo|rampa Brancaleone|
      via Alessandro Volta|piazzetta Santa Lucia|campo dei Fiori|via Nazionale|scalinata Bernini
    `),
    towns: listOf(`
      Castelverde|Montefiore|Borgo San Lazzaro|San Donato|Pieve di Sopra|Roccabruna|Villafranca|
      Campolongo|Torrenova|Santa Fiora|Acquaviva|Valsecca|Cuneo|Terni|Rieti|Matera|Asti|Lecco|Lodi|
      Biella|Massa|Pistoia|Trani|Crotone|Nuoro|Olbia|Imola|Faenza|Jesi|Schio|Marsala|Gela|Formia|
      Teramo|Belluno|Rovigo|Chieti|Isernia|Enna|Ivrea
    `),
    frames: listOf(`
      Abito in {S} 14, a {T}.|Indirizzo: {S}, 8 - 40121 {T}|Il pacco si trova in {S} n. 27, {T}.|
      Ci siamo trasferiti in {S} 103 a {T}.|L'ufficio è in {S} 5, {T}.|
      Ci vediamo in {S}, vicino a {T}.|C'è stato un incendio in {S} ad {T}.|
      Spedire a {S} 12/A, {T}.
    `),
    near: listOf(`
      Viene dalla ‹Garfagnara›.|Una casa nel ‹Montefeltro›.|Vacanze sull'‹Altopiano di Asiago›.|
      Vini delle ‹Langhe›.|Lavora all'‹Aquila›.|Piove sul ‹Gargano›.|Un volo dagli ‹Abruzzi›.|
      Andarono nell'‹Agro Pontino›.|Torna dal ‹Cadore›.|Il treno per la ‹Valtellina› parte.
    `),
    plain: listOf(`
      I lavori sono in corso.|Per via del traffico ho tardato.|È la via più semplice.|
      Vai via subito.|Nel corso degli anni è cambiato.|La piazza è vuota.|In largo anticipo.|
      La strada è lunga.|Una galleria di foto.|Nella pratica non funziona.|
      Dal punto di vista tecnico va bene.|Sul tavolo ci sono due libri.|Alla fine è andata bene.|
      Via libera al progetto.|Il campo è obbligatorio.|Dalle nove alle cinque.|
      Il Corso di cucina è pieno.|Il passaggio è chiuso.|La salita è dura.|All'inizio era facile.
    `),
  },
  {
    language: "Portuguese",
    streets: listOf(`
      rua das Oliveiras|avenida Paulo Sarmento|praça da Liberdade|travessa do Moinho|
      largo do Carmo|alameda dos Pinheiros|rodovia Anhanguera|estrada da Ribeira|calçada da Glória|
      beco do Jasmim|Av. Rio Branco|R. Augusta Lemos|rua Coronel Bento|ladeira da Misericórdia|
      via Dutra|viela das Flores|rua Sete de Setembro|avenida Almirante Reis|praceta Sá Carneiro|
      rotunda da Boavista|bairro do Limoeiro|quinta do Lago|parque das Nações|rua Doutor Ramalho|
      cais do Sodré|passeio de São Roque|jardim Botânico|setor Bueno|loteamento Bela Vista|
      rua Nova|marginal Tietê|azinhaga dos Lameiros|conjunto Santa Rita|rampa das Necessidades|
      vila Madalena|urbanização Quinta Nova|escadinhas de São Cristóvão|rua Dom Pedro|
      sítio Boa Esperança|travessa Dr. Veloso
    `),
    towns: listOf(`
      Vila Velha|São Bento|Campo Alegre|Ribeira Nova|Santa Cruz|Porto Belo|Monte Claro|
      Águas Claras|Serra Azul|Vale Formoso|Pedra Branca|Lagoa Seca|Évora|Tavira|Lagos|Braga|Tomar|
      Leiria|Viseu|Guarda|Beja|Sines|Olinda|Bauru|Itu|Palmas|Natal|Sobral|Londrina|Osasco|Macapá|
      Betim|Santos|Ilhéus|Joinville|Caxias|Pelotas|Mafra|Elvas|Loulé
    `),
    frames: listOf(`
      Moro na {S}, 14, em {T}.|Morada: {S}, 8, 4000-123 {T}|A encomenda está na {S} n.º 27, {T}.|
      Mudámos para a {S} 103, em {T}.|O escritório fica na {S} 5, {T}.|
      Encontramo-nos na {S}, perto de {T}.|Houve um incêndio na {S}, em {T}.|
      Envie para {S}, 12, 2.º esq., {T}.
    `),
    near: listOf(`
      Ele veio do ‹Barrocal›.|Uma casa na ‹Ericeirinha›.|Férias nos ‹Lençóis›.|
      Vinhos das ‹Beiras›.|Foi ao ‹Minho›.|Voltou da ‹Amadora›.|Viajou pelo ‹Pantanal›.|
      Chuva no ‹Alentejo›.|Um voo dos ‹Açores›.|Passeio pela ‹Arrábida›.
    `),
    plain: listOf(`
      A rua estava vazia.|Por via das dúvidas, guarde.|O largo é bonito.|A estrada é longa.|
      Em via de extinção.|O parque fecha às seis.|Na prática não funciona.|No fim deu tudo certo.|
      O setor cresceu pouco.|Uma praça cheia de gente.|Da próxima vez avise.|
      O conjunto de dados falhou.|Pelo menos chegou.|A quinta reunião foi curta.|
      Ao lado há um café.|Um jardim com flores.|A Via Sacra é lida hoje.|O beco não tem saída.|
      Dos dois, prefiro o azul.|A vila é pequena.
    `),
  },
  {
    language: "Danish",
    streets: listOf(`
      Kirkegade|Strandvejen|Gammel Kongevej|Møllevænget|Torvet|Nørre Allé|Skolestræde|Havnepladsen|
      Lindealléen|Sønder Boulevard|Rosenhaven|Åboulevarden|Bakkevej|Store Rådhusstræde|Ved Volden|
      Vester Voldgade|Bag Kirken|Elmestien|Søndergade|Fiskerkajen|Lille Strandstræde|Grønnegade|
      På Bakken|Ny Østergade|Kløvermarksvej|Slotspladsen|Ndr. Ringgade|Enghave Plads|Præstemarken|
      Over Byen|Jens Bangs Gade|Hovedgaden|Tværvej|Stationsvej|Vestre Kaj|Birkelunden|
      Sankt Pauls Plads|Ågade|Toldbodgade|Industrivej
    `),
    towns: listOf(`
      Nørreby|Sønderhave|Vesterlund|Strandby|Højbjerg|Skovlunde|Ry|Hobro|Ribe|Skive|Struer|Varde|
      Tønder|Nyborg|Assens|Faaborg|Køge|Korsør|Rønne|Stege|Odder|Grenaa|Ebeltoft|Hadsund|Thisted|
      Lemvig|Brønderslev|Sæby|Løgstør|Haslev|Præstø|Maribo|Nakskov|Kerteminde|Bogense|Middelfart|
      Give|Billund|Ikast|Bjerringbro
    `),
    frames: listOf(`
      Jeg bor på {S} 14 i {T}.|Adresse: {S} 8, 8000 {T}|Pakken ligger i {S} 27, {T}.|
      Vi er flyttet til {S} 103 i {T}.|Kontoret ligger {S} 5, {T}.|Vi mødes ved {S} nær {T}.|
      Der var brand i {S} i {T}.|Send det til {S} 12, 2. tv., {T}.
    `),
    near: listOf(`
      Han kommer fra ‹Hedelandet›.|Et hus ved ‹Limfjorden›.|Ferie på ‹Sejerø›.|
      De rejste til ‹Færøerne›.|Hun er født i ‹Vendsyssel›.|Regn over ‹Kattegat›.|Vin fra ‹Mosel›.|
      En tur langs ‹Gudenåen›.|Tog mod ‹Lolland›.|Folk på ‹Amager› klager.
    `),
    plain: listOf(`
      På vej hjem ringede han.|Der er plads til alle.|Torvet er tomt i dag.|I gang med arbejdet.|
      Vejen er lang.|Gaden var stille.|Haven skal klippes.|Ved siden af står en stol.|
      Over tid bliver det bedre.|Pladsen er lille.|I dag er det mandag.|Kajen er våd.|
      Til sidst gik det godt.|Bag ideen er der arbejde.|Stien findes ikke.|Fra nu af gælder det.|
      Parken lukker klokken seks.|Broen er åben.|På den måde virker det.|Porten er låst.
    `),
  },
  {
    language: "Norwegian",
    streets: listOf(`
      Kirkegata|Storgata|Strandveien|Møllebakken|Torget|Nedre Slottsgate|Skippergata|Parkveien|
      Olav Trygvesons gate|Bryggen|Fjellveien|Øvre Torggate|Skolesvingen|Havnegata|
      Sankt Hanshaugen|Kongens gate|Bjørkealleen|Rådhusplassen|Elvebredden|Gamle Drammensvei|
      Sjøgata|Lille Grensen|Solbakken|Vestre Torggaten|Tverrveien|Ringveien|Nygårdsgaten|Granstien|
      Jernbanetorget|Kaigata|Prestegårdsveien|Lunden|Industriveien|Dronningens gate|Åsveien|
      Skogfaret|Nordre gate|Toppen|Teglverksgata|Ole Vigs gate
    `),
    towns: listOf(`
      Nordvik|Sandnes|Vestby|Fjellhamar|Sørnes|Granvin|Molde|Hamar|Gjøvik|Voss|Bodø|Narvik|Alta|
      Florø|Førde|Levanger|Steinkjer|Namsos|Røros|Kragerø|Risør|Mandal|Farsund|Flekkefjord|
      Egersund|Bryne|Stord|Leirvik|Odda|Sogndal|Otta|Vinstra|Lom|Raufoss|Moss|Halden|Askim|Ski|
      Drøbak|Horten
    `),
    frames: listOf(`
      Jeg bor i {S} 14 i {T}.|Adresse: {S} 8, 7013 {T}|Pakken ligger på {S} 27, {T}.|
      Vi har flyttet til {S} 103 i {T}.|Kontoret ligger i {S} 5, {T}.|Vi møtes ved {S} nær {T}.|
      Det brant i {S} i {T}.|Send det til {S} 12B, {T}.
    `),
    near: listOf(`
      Han kommer fra ‹Helgelia›.|En hytte på ‹Hardangervidda›.|Ferie i ‹Lofoten›.|
      De reiste til ‹Svalbard›.|Hun er født på ‹Jæren›.|Snø over ‹Dovrefjell›.|Tur langs ‹Glomma›.|
      Toget mot ‹Østfold› er sent.|Folk fra ‹Sørlandet› vet det.|Et hus ved ‹Mjøsa›.
    `),
    plain: listOf(`
      På vei hjem ringte han.|Det er plass til alle.|Torget er tomt i dag.|Veien er lang.|
      Gata var stille.|Ved siden av står en stol.|I gang med arbeidet.|Til slutt gikk det bra.|
      Parken stenger klokka seks.|Over tid blir det bedre.|Stien finnes ikke.|
      Fra nå av gjelder det.|Bakken er våt.|I dag er det mandag.|Porten er låst.|Broen er åpen.|
      På den måten virker det.|Plassen er liten.|Bryggen er ny.|Mot slutten ble det spennende.
    `),
  },
  {
    language: "Swedish",
    streets: listOf(`
      Kyrkogatan|Storgatan|Strandvägen|Kvarnbacken|Stora Torget|Nedre Slottsgatan|Skeppargränd|
      Parkallén|Gustav Vasas väg|Norra Hamngatan|Skolgatan|Lilla Nygatan|Björkstigen|Rådhustorget|
      Åpromenaden|Gamla Landsvägen|Södra Kajen|Östra Esplanaden|Sankt Eriks plan|Drottninggatan|
      Fiskartorpsvägen|Ringvägen|Trädgårdsgränd|Järnvägsgatan|Västra Bangatan|Kungsgatan|
      Tallbacken|Slottsbacken|Ekbacksvägen|Prästgårdsgatan|Industrivägen|Karl Johans gata|
      Övre Husargatan|Klosterplatsen|Brunnsparken|Långa Raden|Hantverkargatan|Sveaplan|
      Lindhagens allé|Tvärgränd
    `),
    towns: listOf(`
      Norrby|Sandviken|Västerås|Lindköping|Mora|Falun|Kalmar|Visby|Ystad|Lund|Eslöv|Höör|Växjö|
      Nybro|Oskarshamn|Vimmerby|Eksjö|Tranås|Motala|Skara|Lidköping|Mariestad|Säffle|Arvika|Sunne|
      Karlskoga|Nora|Sala|Avesta|Gävle|Söderhamn|Hudiksvall|Härnösand|Kramfors|Umeå|Piteå|Boden|
      Kiruna|Trosa|Flen
    `),
    frames: listOf(`
      Jag bor på {S} 14 i {T}.|Adress: {S} 8, 411 05 {T}|Paketet ligger på {S} 27, {T}.|
      Vi har flyttat till {S} 103 i {T}.|Kontoret ligger på {S} 5, {T}.|Vi ses vid {S} nära {T}.|
      Det brann på {S} i {T}.|Skicka det till {S} 12 B, {T}.
    `),
    near: listOf(`
      Han kommer från ‹Hedebygden›.|En stuga vid ‹Vättern›.|Semester på ‹Orust›.|
      De reste till ‹Åland›.|Hon är född i ‹Dalsland›.|Snö över ‹Jämtland›.|
      Tåget mot ‹Skåne› är sent.|En tur längs ‹Klarälven›.|Folk från ‹Norrland› vet.|
      Vin från ‹Mosel›.
    `),
    plain: listOf(`
      På väg hem ringde han.|Det finns plats för alla.|Torget är tomt i dag.|Vägen är lång.|
      Gatan var tyst.|Vid sidan av står en stol.|I gång med arbetet.|Till slut gick det bra.|
      Parken stänger klockan sex.|Över tid blir det bättre.|Stigen finns inte.|
      Från och med nu gäller det.|Backen är hal.|I dag är det måndag.|Porten är låst.|
      Bron är öppen.|På så sätt fungerar det.|Platsen är liten.|Mot slutet blev det spännande.|
      En lång rad fel.
    `),
  },
  {
    language: "Polish",
    streets: listOf(`
      ulica Kwiatowa|ul. Długa|aleja Jana Kilińskiego|plac Wolności|al. Niepodległości|
      os. Słoneczne|rynek Główny|ul. Świętego Marcina|ulica Mickiewicza|pl. Zamkowy|
      osiedle Piastowskie|bulwar Nadwiślański|ul. 3 Maja|rondo Mogilskie|szosa Lubicka|
      ul. Generała Maczka|skwer Kościuszki|trakt Królewski|ul. Polna|ulica Stara Droga|
      aleje Jerozolimskie|ul. Wojska Polskiego|zaułek Rybny|wybrzeże Kościuszkowskie|
      ul. Księdza Skorupki|promenada Gwiazd|ulica Pod Lipami|ul. Ogrodowa|plac Trzech Krzyży|
      ul. Nad Potokiem|droga Dębińska|ul. Jana Matejki|kolonia Zręby|pasaż Różyckiego|ulica Leśna|
      ul. Królowej Jadwigi|most Grunwaldzki|ul. Szkolna|park Skaryszewski|ul. Zielone Wzgórze
    `),
    towns: listOf(`
      Nowa Wola|Kamienna Góra|Stary Las|Zalesie Dolne|Bielawa|Olkusz|Tczew|Kutno|Płock|Ełk|Krosno|
      Sanok|Nysa|Brzeg|Piła|Konin|Leszno|Śrem|Żary|Żagań|Iława|Ostróda|Mława|Pułtusk|Siedlce|Chełm|
      Zamość|Puławy|Kielce|Radom|Sopot|Hel|Łeba|Słupsk|Koszalin|Wałcz|Gniezno|Września|Jarocin|
      Kępno
    `),
    frames: listOf(`
      Mieszkam przy {S} 14, {T}.|Adres: {S} 8, 30-001 {T}|Paczka jest na {S} 27, {T}.|
      Przeprowadziliśmy się na {S} 103, {T}.|Biuro mieści się przy {S} 5, {T}.|
      Spotkamy się na {S}, {T}.|Proszę wysłać na {S} 12/4, {T}.|Pożar wybuchł na {S}, {T}.
    `),
    near: listOf(`
      Pochodzi z ‹Podgórza Zachodniego›.|Dom w ‹Beskidzie Niskim›.|Wakacje na ‹Mazurach›.|
      Pojechali do ‹Zakopanego›.|Urodziła się na ‹Kaszubach›.|Deszcz nad ‹Bałtykiem›.|
      Pociąg do ‹Krakowa› odjechał.|Wycieczka w ‹Bieszczady›.|Ludzie ze ‹Śląska› wiedzą.|
      Mieszka pod ‹Warszawą›.
    `),
    plain: listOf(`
      W drodze do domu zadzwonił.|Plac jest pusty.|Droga jest długa.|Na początku było łatwo.|
      Ulica była cicha.|W parku grają dzieci.|Do końca tygodnia zdążymy.|Na rynku jest spokojnie.|
      Aleja jest ciemna.|Most jest otwarty.|Z tego powodu czekamy.|Osiedle rośnie szybko.|
      Pod koniec było ciekawie.|W ten sposób działa.|Nad tym pracujemy.|Od dziś obowiązuje.|
      Park zamykają o szóstej.|Przy okazji dziękuję.|Za chwilę wracam.|Kolonia letnia dla dzieci.
    `),
  },
  {
    language: "Slovak",
    streets: listOf(`
      Hlavná ulica|ulica Slobody|námestie Mieru|ul. Kvetná|Lipová ulica|nábrežie Rudnaya|
      Štúrova ulica|cesta na Kamzík|nám. Oslobodenia|Dlhá ulica|trieda Hradná|sídlisko Západ|
      Školská ulica|Jána Smreka|Nová cesta|Hviezdoslavovo námestie|ulica Pod Hájom|Poľná ulica|
      alej Slobody|Mostová ulica|Zámocká cesta|Ružová dolina|ulica 29. augusta|Kapitána Nálepku|
      Mlynská ulica|Radničné námestie|Vajanského nábrežie|Krátka ulica|ulica Svätého Michala|
      Horný rad|Obchodná ulica|Letná ulica|Pri Potoku|Na Vyhliadke|Garbiarska ulica|
      bulvár Svetozára|Tichá ulica|Kukučínova ulica|Sadová ulica|Železničná ulica
    `),
    towns: listOf(`
      Nová Lehota|Dolný Kubín|Horné Lazy|Stará Voda|Brezno|Zvolen|Levice|Nitra|Trnava|Senica|
      Skalica|Holíč|Malacky|Pezinok|Myjava|Ilava|Púchov|Bytča|Čadca|Martin|Ružomberok|Poprad|
      Kežmarok|Levoča|Bardejov|Svidník|Humenné|Snina|Michalovce|Trebišov|Rožňava|Revúca|Lučenec|
      Krupina|Detva|Šahy|Komárno|Štúrovo|Šamorín|Galanta
    `),
    frames: listOf(`
      Bývam na adrese {S} 14, {T}.|Adresa: {S} 8, 040 01 {T}|Balík je na {S} 27, {T}.|
      Presťahovali sme sa na {S} 103, {T}.|Kancelária je na {S} 5, {T}.|Stretneme sa na {S}, {T}.|
      Pošlite to na {S} 12, {T}.|Požiar vypukol na {S}, {T}.
    `),
    near: listOf(`
      Pochádza z ‹Hornej Doliny›.|Dom na ‹Zemplíne›.|Dovolenka v ‹Tatrách›.|
      Odišli do ‹Bratislavy›.|Narodila sa na ‹Orave›.|Dážď nad ‹Dunajom›.|Vlak do ‹Košíc› mešká.|
      Výlet do ‹Pienin›.|Ľudia zo ‹Spiša› vedia.|Býva pri ‹Žiline›.
    `),
    plain: listOf(`
      Cestou domov zavolal.|Námestie je prázdne.|Cesta je dlhá.|Na začiatku to bolo ľahké.|
      Ulica bola tichá.|V parku sa hrajú deti.|Do konca týždňa to stihneme.|Na trhu je pokoj.|
      Most je otvorený.|Z tohto dôvodu čakáme.|Sídlisko rastie.|Pod vplyvom dažďa.|
      V tomto prípade nie.|Nad tým pracujeme.|Od dnes to platí.|Park zatvárajú o šiestej.|
      Pri tejto príležitosti ďakujem.|Za chvíľu som späť.|Na konci bolo dobre.|
      Do práce chodím pešo.
    `),
  },
  {
    language: "Croatian",
    streets: listOf(`
      ulica Marka Marulića|Trg slobode|Ilica Gornja|Vukovarska cesta|ul. Kralja Tomislava|
      avenija Dubrovnik|obala Lazareta|Radnička cesta|prolaz Zdenca|Šetalište Marjan|
      naselje Vrbani|put Skalica|Ulica lipa|trg Svetog Marka|Savska ulica|Zagrebačka cesta|Ribnjak|
      stube Tita Brezovačkog|Ulica Ivana Gundulića|Duga ulica|riva Bodulica|Kamenita ulica|
      poljana Zvonimira|Vinogradska cesta|Ulica grada Vukovara|odvojak Medveščak|Školska ulica|
      Trg hrvatskih velikana|Nova cesta|park Zrinjevac|aleja Bologne|Obala kneza Branimira|
      Primorska ulica|Lovački put|Stara ulica|Trg žrtava|Kolodvorska ulica|dolac Mali|
      Crkvena ulica|Ulica breza
    `),
    towns: listOf(`
      Nova Vas|Gornji Lug|Donje Selo|Sveti Juraj|Sisak|Karlovac|Osijek|Đakovo|Našice|Požega|Kutina|
      Čakovec|Varaždin|Krapina|Zabok|Samobor|Ogulin|Gospić|Senj|Rab|Krk|Cres|Pula|Rovinj|Poreč|
      Pazin|Opatija|Zadar|Nin|Knin|Šibenik|Trogir|Split|Sinj|Imotski|Makarska|Metković|Hvar|Vis|
      Korčula
    `),
    frames: listOf(`
      Živim na adresi {S} 14, {T}.|Adresa: {S} 8, 10000 {T}|Paket je u {S} 27, {T}.|
      Preselili smo se u {S} 103, {T}.|Ured je na adresi {S} 5, {T}.|
      Nalazimo se kod {S}, blizu {T}.|Pošaljite na {S} 12, {T}.|Požar je izbio u {S}, {T}.
    `),
    near: listOf(`
      Dolazi iz ‹Donjeg Polja›.|Kuća u ‹Zagorju›.|Odmor na ‹Braču›.|Otišli su u ‹Dalmaciju›.|
      Rođena je u ‹Slavoniji›.|Kiša nad ‹Jadranom›.|Vlak za ‹Rijeku› kasni.|Izlet do ‹Plitvica›.|
      Ljudi iz ‹Istre› znaju.|Živi kod ‹Zagreba›.
    `),
    plain: listOf(`
      Na putu kući je nazvao.|Trg je prazan.|Cesta je duga.|Na početku je bilo lako.|
      Ulica je bila tiha.|U parku se igraju djeca.|Do kraja tjedna stižemo.|Na tržištu je mirno.|
      Most je otvoren.|Iz tog razloga čekamo.|Naselje raste.|Pod utjecajem kiše.|U tom slučaju ne.|
      Nad tim radimo.|Od danas vrijedi.|Park zatvaraju u šest.|Uz to hvala.|Za trenutak se vraćam.|
      Na kraju je bilo dobro.|Put do uspjeha je dug.
    `),
  },
  {
    language: "Serbian",
    streets: listOf(`
      ulica Kneza Miloša|Trg Republike|bulevar Oslobođenja|ul. Cara Dušana|Vojvode Stepe|Novi put|
      kej Oslobođenja|naselje Braće Jerković|Ulica lipa|Bulevar kralja Petra|Glavna ulica|
      sokak Zlatni|Ulica Nikole Tesle|trg Slavija|Zrenjaninski put|Despota Stefana|Dunavska ulica|
      autoput Bratstvo|prolaz Skadarlija|Ulica Vuka Karadžića|Obilićev venac|Šumadijska ulica|
      šetalište Lazara Vozarevića|Majke Jevrosime|Školska ulica|Ibarska magistrala|
      Ulica Branka Radičevića|Nova ulica|Trg slobode|Svetog Save|bul. Mihajla Pupina|Savski nasip|
      Železnička ulica|Omladinskih brigada|Prvomajska ulica|Gospodar Jevremova|
      Ulica Jovana Cvijića|Stari put|Ribarska ulica|park Kalemegdan
    `),
    towns: listOf(`
      Novo Selo|Bela Voda|Donja Reka|Gornji Do|Niš|Čačak|Užice|Valjevo|Šabac|Loznica|Ruma|Inđija|
      Vrbas|Kula|Sombor|Subotica|Senta|Kikinda|Zrenjanin|Vršac|Pančevo|Smederevo|Požarevac|Bor|
      Zaječar|Negotin|Kladovo|Jagodina|Ćuprija|Paraćin|Kruševac|Kraljevo|Vranje|Leskovac|Pirot|
      Prokuplje|Bar|Budva|Kotor|Zenica
    `),
    frames: listOf(`
      Živim na adresi {S} 14, {T}.|Adresa: {S} 8, 11000 {T}|Paket je u {S} 27, {T}.|
      Preselili smo se u {S} 103, {T}.|Kancelarija je na adresi {S} 5, {T}.|
      Nalazimo se kod {S}, blizu {T}.|Pošaljite na {S} 12, {T}.|Požar je izbio u {S}, {T}.
    `),
    near: listOf(`
      Dolazi iz ‹Donjeg Polja›.|Kuća u ‹Banatu›.|Odmor na ‹Zlatiboru›.|Otišli su u ‹Vojvodinu›.|
      Rođena je u ‹Šumadiji›.|Kiša nad ‹Beogradom›.|Voz za ‹Suboticu› kasni.|Izlet do ‹Đerdapa›.|
      Ljudi iz ‹Srema› znaju.|Živi kod ‹Niša›.
    `),
    plain: listOf(`
      Na putu kući je pozvao.|Trg je prazan.|Put je dug.|Na početku je bilo lako.|
      Ulica je bila tiha.|U parku se igraju deca.|Do kraja nedelje stižemo.|Na tržištu je mirno.|
      Most je otvoren.|Iz tog razloga čekamo.|Naselje raste.|Pod uticajem kiše.|U tom slučaju ne.|
      Nad tim radimo.|Od danas važi.|Park zatvaraju u šest.|Uz to hvala.|Za trenutak se vraćam.|
      Na kraju je bilo dobro.|Bulevar je zatvoren.
    `),
  },
  {
    language: "Russian",
    streets: listOf(`
      улица Садовая|ул. Лермонтова|проспект Мира|пр. Ленина|переулок Гоголя|площадь Победы|
      набережная Фонтанки|бульвар Яна Райниса|шоссе Энтузиастов|пер. Кривой|ул. Большая Морская|
      Тверская улица|проезд Серебрякова|тупик Лесной|аллея Героев|Невский проспект|пл. Революции|
      ул. Академика Павлова|Кутузовский проспект|микрорайон Северный|улица 8 Марта|линия Кадетская|
      тракт Сибирский|бул. Шевченко|наб. Реки Мойки|ул. Генерала Карбышева|Красная площадь|
      просп. Вернадского|спуск Андреевский|Старый Арбат|квартал Молодёжный|ул. Зелёная|
      мост Лейтенанта Шмидта|Рязанское шоссе|посёлок Дачный|ул. Некрасова|Малая Бронная|
      проспект Строителей|дорога Лыжная|ул. Полевая
    `),
    towns: listOf(`
      Новосёлово|Берёзовка|Верхний Яр|Старый Оскол|Кашира|Клин|Дубна|Тверь|Ржев|Торжок|Псков|Луга|
      Выборг|Елец|Орёл|Брянск|Калуга|Рыбинск|Углич|Кострома|Плёс|Шуя|Муром|Саров|Пенза|Сызрань|
      Пермь|Кунгур|Миасс|Курган|Тобольск|Бийск|Абакан|Братск|Чита|Канск|Ейск|Анапа|Сочи|Нальчик
    `),
    frames: listOf(`
      Я живу по адресу {S}, 14, {T}.|Адрес: {S}, д. 8, г. {T}|Посылка лежит на {S}, 27, город {T}.|
      Мы переехали на {S}, 103, {T}.|Офис находится на {S}, 5, {T}.|Встретимся у {S}, {T}.|
      Отправьте на {S}, д. 12, кв. 4, {T}.|Пожар случился на {S}, {T}.
    `),
    near: listOf(`
      Он приехал из ‹Заречья›.|Дом в ‹Подмосковье›.|Отпуск на ‹Байкале›.|Они уехали в ‹Карелию›.|
      Она родилась на ‹Урале›.|Дождь над ‹Невой›.|Поезд до ‹Казани› опаздывает.|
      Люди с ‹Камчатки› знают.|Поездка по ‹Кавказу›.|Он живёт под ‹Москвой›.
    `),
    plain: listOf(`
      По дороге домой он позвонил.|Площадь пуста.|Дорога длинная.|В начале было легко.|
      Улица была тихой.|В парке играют дети.|До конца недели успеем.|На рынке спокойно.|
      Мост открыт.|Из этого следует вывод.|Посёлок растёт.|Под влиянием дождя.|В этом случае нет.|
      Над этим работаем.|С сегодняшнего дня действует.|Парк закрывают в шесть.|У нас всё хорошо.|
      За окном снег.|На конце было хорошо.|Проезд бесплатный.
    `),
  },
  {
    language: "Hindi",
    streets: listOf(`
      गुलाब मार्ग|नेहरू रोड|सरोजिनी नगर|गांधी चौक|शिवाजी पथ|टैगोर गली|लाल बहादुर मार्ग|कमला कॉलोनी|
      राजेंद्र बाज़ार|सुभाष मार्ग|विवेकानंद रोड|आनंद विहार|पटेल नगर|अशोक मार्ग|मोती गली|रानी बाग|
      जवाहर चौक|इंदिरा कॉलोनी|भगत सिंह मार्ग|तिलक रोड|लक्ष्मी नगर|हनुमान गली|महात्मा गांधी रोड|
      वसंत कुंज|प्रताप मार्ग|आज़ाद चौक|चंदन वन|कबीर नगर|रवींद्र पथ|सूरज कॉलोनी|नई सड़क|तुलसी मार्ग|
      मीरा रोड|बापू बाज़ार|हरि नगर|गोविंद मार्ग|संतोष विहार|स्टेशन रोड|मंदिर मार्ग|झाँसी रोड
    `),
    towns: listOf(`
      रामपुर|सूरतगढ़|नयागांव|किशनगंज|देवगढ़|इटावा|मेरठ|झाँसी|कोटा|बीकानेर|उज्जैन|रीवा|सतना|सागर|
      दमोह|गया|आरा|छपरा|पटना|राँची|धनबाद|बोकारो|कानपुर|आगरा|मथुरा|अलीगढ़|बरेली|मुरादाबाद|सहारनपुर|
      रुड़की|ऋषिकेश|शिमला|मंडी|पानीपत|करनाल|हिसार|रोहतक|अलवर|अजमेर|पाली
    `),
    frames: listOf(`
      मैं 14 {S}, {T} में रहता हूँ।|पता: 8, {S}, {T} 302001|पैकेट 27 {S}, {T} पर है।|
      हम {S}, {T} चले गए।|कार्यालय 5 {S}, {T} में है।|हम {S}, {T} के पास मिलेंगे।|
      इसे 12 {S}, {T} भेजें।|{S}, {T} में आग लगी।
    `),
    near: listOf(`
      वह ‹कच्छ› से आया।|घर ‹मालवा› में है।|वे ‹गोवा› गए।|ट्रेन ‹दिल्ली› जा रही है।|
      उसका जन्म ‹अवध› में हुआ।|‹गंगा› के किनारे चलें।|‹केरल› में बारिश हुई।|वह ‹मुंबई› से लौटा।|
      ‹लद्दाख› की यात्रा।|लोग ‹बिहार› के हैं।
    `),
    plain: listOf(`
      सड़क लंबी है।|रास्ता साफ है।|बाज़ार आज बंद है।|यह मार्ग कठिन है।|गली में शांति थी।|
      पार्क में बच्चे खेलते हैं।|अंत में सब ठीक हुआ।|इस बारे में सोचें।|नगर बढ़ रहा है।|
      काम जारी है।|आज सोमवार है।|दरवाज़ा बंद है।|पुल खुला है।|यहाँ से शुरू करें।|
      हम काम पर जाते हैं।|इस मामले में नहीं।|कॉलोनी नई है।|फ़ाइल यहाँ है।|कृपया प्रतीक्षा करें।|
      चौक पर भीड़ थी।
    `),
  },
  {
    language: "Telugu",
    streets: listOf(`
      గాంధీ రోడ్డు|నెహ్రూ వీధి|టాగోర్ మార్గ్|సుభాష్ నగర్|లక్ష్మీ కాలనీ|రామాలయం వీధి|స్టేషన్ రోడ్డు|
      శివాజీ చౌక్|తిలక్ రోడ్డు|పటేల్ నగర్|ఇందిరా కాలనీ|భగత్ సింగ్ రోడ్డు|గోపాల వీధి|
      వెంకటేశ్వర కాలనీ|రాజీవ్ మార్గ్|కృష్ణా నగర్|బాపూజీ వీధి|మార్కెట్ రోడ్డు|ఆజాద్ చౌక్|
      సరోజిని వీధి|అశోక్ నగర్|హనుమాన్ వీధి|కమలా కాలనీ|ప్రకాశం రోడ్డు|మోతీ గల్లీ|వివేకానంద నగర్|
      పాత బస్తీ|విద్యా నగర్|గులాబ్ వీధి|తులసి కాలనీ|శాంతి నగర్|కబీర్ మార్గ్|హరి వీధి|సీతారామ కాలనీ|
      జవహర్ నగర్|బంజారా రోడ్డు|గణేష్ వీధి|నల్లగొండ రోడ్డు|కోట వీధి|సూర్య నగర్
    `),
    towns: listOf(`
      రామాపురం|కొత్తపల్లి|వెంకటాపురం|గుంటూరు|తెనాలి|బాపట్ల|ఒంగోలు|నెల్లూరు|కావలి|గూడూరు|తిరుపతి|
      చిత్తూరు|మదనపల్లె|కడప|ప్రొద్దుటూరు|కర్నూలు|నంద్యాల|ఆదోని|అనంతపురం|హిందూపురం|వరంగల్|ఖమ్మం|
      నల్గొండ|సూర్యాపేట|కరీంనగర్|జగిత్యాల|నిజామాబాద్|ఆదిలాబాద్|మంచిర్యాల|సిద్దిపేట|మెదక్|
      వికారాబాద్|ఏలూరు|భీమవరం|నర్సాపురం|కాకినాడ|అమలాపురం|విజయనగరం|పాలకొండ|పార్వతీపురం
    `),
    frames: listOf(`
      నేను 14 {S}, {T} లో ఉంటాను.|చిరునామా: 8, {S}, {T} 522001|ప్యాకెట్ 27 {S}, {T} లో ఉంది.|
      మేము {S}, {T} కు మారాము.|కార్యాలయం 5 {S}, {T} లో ఉంది.|మనం {S}, {T} వద్ద కలుద్దాం.|
      దీన్ని 12 {S}, {T} కు పంపండి.|{S}, {T} లో అగ్ని ప్రమాదం జరిగింది.
    `),
    near: listOf(`
      అతను ‹కోనసీమ› నుండి వచ్చాడు.|ఇల్లు ‹రాయలసీమ› లో ఉంది.|వారు ‹గోవా› కు వెళ్లారు.|
      రైలు ‹ఢిల్లీ› కు వెళ్తోంది.|ఆమె ‹తెలంగాణ› లో పుట్టింది.|‹గోదావరి› వద్ద నడిచాము.|
      ‹కేరళ› లో వర్షం పడింది.|అతను ‹ముంబై› నుండి తిరిగొచ్చాడు.|‹అరకు› కు ప్రయాణం.|
      ‹బీహార్› నుండి ప్రజలు వచ్చారు.
    `),
    plain: listOf(`
      రోడ్డు పొడవుగా ఉంది.|మార్గం కష్టం.|మార్కెట్ ఈరోజు మూసి ఉంది.|వీధి నిశ్శబ్దంగా ఉంది.|
      పార్కులో పిల్లలు ఆడుతున్నారు.|చివరికి అంతా బాగుంది.|దీని గురించి ఆలోచించండి.|
      నగరం పెరుగుతోంది.|పని కొనసాగుతోంది.|ఈరోజు సోమవారం.|తలుపు మూసి ఉంది.|వంతెన తెరిచి ఉంది.|
      ఇక్కడ నుండి ప్రారంభించండి.|మేము పనికి వెళ్తాము.|ఈ సందర్భంలో కాదు.|కాలనీ కొత్తది.|
      ఫైల్ ఇక్కడ ఉంది.|దయచేసి వేచి ఉండండి.|అక్కడ రద్దీ ఉంది.|ఇది కొత్త దారి.
    `),
  },
  {
    language: "Chinese",
    streets: listOf(`
      梧桐路|青云街|解放大道|幸福巷|槐花胡同|滨江大道|建国东路|长乐街|学府路|石桥弄|人民南路|望湖路|翠竹街|新华大街|金沙江路|桂花巷|和平里|朝阳路|东湖路|柳荫街|书院路|
      临江街|福安里|松林路|中山北路|白鹤街|茶亭街|凤凰路|海棠巷|玉泉路|银杏大道|天桥路|南门大街|荷花池街|红星路|星光大道|芙蓉路|牡丹街|云台路|清溪巷
    `),
    towns: listOf(`
      临水|青石镇|平安县|安平|宜兴|常熟|昆山|丹阳|句容|泰兴|如皋|海门|余姚|慈溪|诸暨|义乌|东阳|兰溪|龙泉|瑞安|福清|永安|石狮|晋江|瑞金|井冈山|曲阜|邹城|荣成|登封|
      偃师|洪湖|赤壁|浏阳|醴陵|阳朔|都江堰|峨眉山|丽江|敦煌
    `),
    frames: listOf(`
      我住在{T}{S}14号。|地址：{T}{S}8号|包裹在{T}{S}27号。|我们搬到了{T}{S}103号。|办公室位于{T}{S}5号。|我们在{T}的{S}见面。|
      请寄到{T}{S}12号。|{T}{S}发生了火灾。
    `),
    near: listOf(`
      他来自‹江南›。|房子在‹浦东›。|他们前往‹西藏›。|她出生在‹四川›。|火车开往‹北京›。|他从‹广州›回来。|我们去‹黄山›旅行。|‹湖南›下了大雨。|他住在‹天津›。|
      船到了‹台湾›。
    `),
    plain: listOf(`
      这条路很长。|街上很安静。|市场今天关门。|路由器坏了。|公园里有孩子。|最后一切都好。|请考虑一下。|桥已经开了。|工作还在进行。|今天是星期一。|门关了。|从这里开始。|
      我们去上班。|这种情况不行。|文件在这里。|请稍等。|那里人很多。|这是一条新路。|道理很简单。|号码不对。
    `),
  },
];

export type AddressText = Readonly<{
  text: string;
  /** What must be hidden: a street from its first capital on, a town, a place. */
  places: readonly Readonly<{ kind: "street" | "town" | "near"; start: number; end: number }>[];
}>;

/** The opening word in small letters ("via", "rue de la") need not be hidden. */
const nameStart = (street: string): number => Math.max(0, street.search(/[\p{Lu}\p{Lo}\d]/u));

function addressOf({ frame, street, town }: Record<"frame" | "street" | "town", string>) {
  const places: { kind: "street" | "town"; start: number; end: number }[] = [];
  let text = "";
  for (const part of frame.split(/(\{[ST]\})/)) {
    const filled = part.replace("{S}", street).replace("{T}", town);
    const end = text.length + filled.length;
    if (part === "{S}") {
      places.push({ kind: "street", start: text.length + nameStart(street), end });
    }
    if (part === "{T}") places.push({ kind: "town", start: text.length, end });
    text += filled;
  }
  return { text, places };
}

function markedPlace(marked: string): AddressText {
  const start = marked.indexOf("‹");
  const end = marked.indexOf("›") - 1;
  return { text: marked.replaceAll(/[‹›]/g, ""), places: [{ kind: "near", start, end }] };
}

/** The texts of one half of a book, those with a place and those without. */
export function textsOf({ book, half }: { book: AddressBook; half: "tune" | "check" }) {
  const isInHalf = (_: string, at: number) => at % 2 === (half === "tune" ? 0 : 1);
  const frames = book.frames.filter(isInHalf);
  const towns = book.towns.filter(isInHalf);
  const addresses = book.streets
    .filter(isInHalf)
    .map((street, at) =>
      addressOf({ street, town: towns[at] ?? "", frame: frames[at % frames.length] ?? "" }),
    );
  return {
    withPlace: [...addresses, ...book.near.filter(isInHalf).map(markedPlace)],
    plain: book.plain.filter(isInHalf),
  };
}
