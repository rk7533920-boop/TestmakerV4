/* Mapping data (build index-39). One place per line:  layer|region|name|lon|lat|fact|extra
   layer: mt mountains, pk peaks, pl plateaus, rg regions, ds deserts, gl grasslands, rv rivers, lk lakes,
          st straits & seas, is islands & channels, dm dams, ps passes, pt ports, pa protected areas,
          ci places, ex extremes, cb countries (tap = shows its neighbours), nw in the news
   region: I = India view, W = World view (continent chosen automatically from lon/lat)
   name: a leading * means the place is in the owner's own notes (shown as "In your notes")
   extra: for cb = the country name exactly as the world map spells it; for others, optional list of countries
          (separated by ;) that are highlighted when the place is tapped (e.g. the countries around a sea).
   Positions are approximate. To remove a place for everybody, delete its line; students can also hide places
   themselves (double-tap, Undo). */
window.MAPDATA=`mt|W|*Andes|-68|-17|Longest range on land; fold mountains; 7 countries (Venezuela to Argentina)|Venezuela;Colombia;Ecuador;Peru;Bolivia;Chile;Argentina
mt|W|*Cordillera|-74|7|Northern Andes; mainly Colombia, a little Venezuela
pk|W|*Aconcagua|-70|-32.7|Highest in S. America (6,960 m); extinct volcano; Argentina–Chile
pk|W|*Ojos del Salado|-68.5|-27.1|Highest active volcano; Argentina–Chile border
pk|W|*Chimborazo|-78.8|-1.5|Ecuador; 6,267 m
pk|W|*Cotopaxi|-78.4|-0.7|Ecuador; 5,896 m
pk|W|*Huascarán|-77.6|-9.1|Peru; extinct
pk|W|*Misti|-71.4|-16.3|Peru; dormant
pl|W|*Bolivian Plateau|-68.5|-18.5|Altiplano; Peru–Bolivia; inter-montane plateau in the Andes
pl|W|*Mato Grosso Plateau|-55|-14|Brazil
pl|W|*Borborema Plateau|-37|-7.5|Brazil
pl|W|*Patagonian Plateau|-69|-45|Argentina; piedmont plateau
ds|W|*Atacama|-69.5|-23.5|Chile; driest desert; Peruvian (Humboldt) cold current
ds|W|*Patagonian Desert|-69|-43|Argentina; Andes rain shadow; westerlies
gl|W|*Llanos|-67|7.5|Venezuela; Orinoco basin
gl|W|*Campos, Cerrado, Caatinga|-46|-10|Brazil
gl|W|*Gran Chaco|-60|-23|Brazil, Bolivia, Paraguay, Argentina
gl|W|*Pampas|-62|-36|Argentina; temperate; alfalfa grass
rv|W|*Amazon|-60|-3.4|From Peru (Andes, Mantaro); largest river; Madeira is largest tributary; mouth at Macapá|Peru;Colombia;Brazil
rv|W|*Orinoco|-66|7.5|Venezuela; Angel Falls; Llanos
rv|W|*Magdalena|-74.7|8|Colombia
rv|W|*Paraná|-55|-26|From Brazilian highlands; Itaipu Dam; La Plata
lk|W|*Maracaibo|-71.6|9.8|Largest lake of S. America; lightning capital; lagoon lake
lk|W|*Titicaca|-69.4|-15.8|Highest navigable lake; Peru–Bolivia
lk|W|*Poopó|-67.1|-18.7|Bolivia
lk|W|*Lagoa dos Patos|-51.3|-31|Largest lagoon lake of Brazil
dm|W|*Itaipu|-54.6|-25.4|Paraná; your notes: largest dam of S. America
ci|W|*Arica|-70.3|-18.5|Chile; driest place
ci|W|*Chuquicamata|-68.9|-22.3|Chile; copper
ci|W|*La Paz|-68.15|-16.5|Bolivia; highest capital
ci|W|*Santos|-46.3|-23.95|Brazil; coffee port (São Paulo is not a port)
ci|W|*Carajás|-50.2|-6.1|Brazil; iron ore mine
ci|W|*Galápagos|-90.5|-0.6|Ecuador
ci|W|*Easter Island|-109.4|-27.1|Chile
ci|W|*Falkland Is.|-59|-51.7|UK
st|W|*Magellan|-70.5|-53.5|Chile; Atlantic–Pacific; Tierra del Fuego
cb|W|*Colombia|-73|4|Touches both the Atlantic (Caribbean) and the Pacific|Colombia
cb|W|*Brazil|-53|-10|Borders every South American country except Chile and Ecuador|Brazil
cb|W|*Ecuador|-78.5|-1.5|Equator; Galápagos|Ecuador
cb|W|*Peru|-75|-10|Andes; Lake Titicaca|Peru
cb|W|*Chile|-71|-33|Long and narrow; Atacama|Chile
cb|W|*Argentina|-64|-34|Pampas; Patagonia|Argentina
cb|W|*Venezuela|-66|7|Llanos; Orinoco; Lake Maracaibo|Venezuela
cb|W|*Bolivia|-64.5|-16.7|Landlocked; La Paz|Bolivia
cb|W|*Paraguay|-58|-23.4|Landlocked|Paraguay
mt|W|*Atlas|-4|32|Fold mountains; Morocco, Algeria, Tunisia
mt|W|*Hoggar|5.5|23.3|Algeria
mt|W|*Tibesti|17.5|21|Libya + Chad
mt|W|*Drakensberg|29|-29.5|Oldest mountains; South Africa
pk|W|*Ras Dashen|38.4|13.2|Ethiopia
pk|W|*Mt Kenya|37.3|-0.15|Extinct volcano; Kenya
pk|W|*Kilimanjaro|37.35|-3.07|Highest in Africa; extinct volcano; Tanzania
pk|W|*Mt Cameroon|9.17|4.2|Active volcano
pl|W|*Katanga Plateau|27|-10|Zambezi origin; copper, tin
ds|W|*Sahara|10|23|12 countries; hamada (rocky), erg (sandy), Sahel (semi-arid); Canary current
ds|W|*Nubian Desert|33.5|21|Sudan
ds|W|*Libyan Desert|25|26|Serir: rocky part
ds|W|*Kalahari|22|-24|Bushman tribe; Botswana
ds|W|*Namib|15|-23|Benguela cold current
gl|W|*Savanna|30|10|Tropical grassland; Sudan
gl|W|*Veld|28|-28|Temperate grassland; South Africa
rv|W|*Nile|31|26|White Nile (Victoria) + Blue Nile (Tana) meet at Khartoum; Atbara joins; Alexandria port; Aswan Dam
rv|W|*Congo|21|0|Cuts equator twice; deepest river; DR Congo; also Zaire; Stanley/Boyoma falls|Dem. Rep. Congo;Congo;Central African Rep.;Cameroon;Angola;Zambia;Tanzania;Burundi;Rwanda
rv|W|*Zambezi|27|-17|Victoria Falls; Kariba; Zambia–Zimbabwe border; origin Katanga Plateau
lk|W|*Manzala|32.1|31.3|Egypt; Suez Canal group (Manzala, Timsah, Bitter lakes)
lk|W|*Nasser|32.9|23|Sudan–Egypt; Aswan High Dam
lk|W|*Tana|37.3|12|Ethiopia; Blue Nile
lk|W|*Assal|42.4|11.65|Djibouti
lk|W|*Turkana|36.1|3.6|Kenya
lk|W|*Albert|30.9|1.7|DR Congo, Uganda
lk|W|*Edward|29.6|-0.4|DR Congo, Uganda
lk|W|*Tanganyika|29.5|-6.2|Longest lake of Africa; Rift Valley; Tanzania, DRC, Burundi, Zambia
lk|W|*Malawi|34.5|-12|Malawi; Rift Valley
lk|W|*Victoria|33|-1|Largest lake of Africa; not in Rift Valley; Uganda, Kenya, Tanzania; equator; White Nile source
lk|W|*Kariba|28.8|-16.7|Zimbabwe–Zambia; not in Rift Valley
lk|W|*Volta|0.1|7|Ghana
lk|W|*Chad|14.3|13.3|Chad
dm|W|*Aswan High Dam|32.88|23.97|Nile; Egypt
dm|W|*Kariba|28.76|-16.52|Zambezi; Zambia–Zimbabwe
dm|W|GERD|35.09|11.21|Blue Nile, Ethiopia; in the news
ci|W|*Victoria Falls|25.86|-17.92|Zambezi; Zambia–Zimbabwe
ci|W|*Khartoum|32.5|15.6|Sudan; Blue and White Nile meet
st|W|*Suez Canal|32.4|30.5|Mediterranean–Red Sea; Egypt
st|W|*Bab-el-Mandeb|43.3|12.6|Red Sea + Gulf of Aden; Yemen–Djibouti
cb|W|*Morocco|-6|32|Atlas Mountains; Strait of Gibraltar|Morocco
cb|W|*Ethiopia|39.5|8.5|Landlocked; Oromia and Amhara; Abyssinian plateau|Ethiopia
cb|W|*Cameroon|12.7|5.7|Mt Cameroon; Lake Chad|Cameroon
cb|W|*Nigeria|8|9.5|Niger River|Nigeria
cb|W|*South Sudan|30.5|7.5|Landlocked|S. Sudan
cb|W|*Uganda|32.4|1.4|Landlocked; Lake Victoria|Uganda
cb|W|*Mozambique|35|-18|Cabo Delgado in the north|Mozambique
mt|W|Rockies|-110|45|Canada–USA
mt|W|Appalachians|-80|38|Eastern USA
mt|W|Alaska Range|-150|63|Alaska
pk|W|Denali|-151|63.1|Highest in North America
ds|W|*Great Basin Desert|-117|40|USA
ds|W|*Sonoran|-112|32.5|USA–Mexico
ds|W|*Chihuahuan|-105.5|30|Mexico
rv|W|*Yukon|-150|65|Alaska to Bering Sea
rv|W|*Mackenzie|-125|66|Longest river of Canada; Beaufort Sea
rv|W|*Fraser|-122|50|Pacific; near Vancouver
rv|W|*St Lawrence|-70|47.5|From Lake Ontario to the Atlantic
rv|W|*Columbia|-120|46|Pacific; Snake River tributary; Columbian Plateau
rv|W|*Colorado|-113|36.3|Colorado Plateau; Gulf of California; Hoover Dam
rv|W|*Mississippi|-91|34|Joins Missouri (longest river of USA); Gulf of Mexico; bird-foot delta
rv|W|*Rio Grande|-103|29|USA–Mexico natural border; Gulf of Mexico
lk|W|*Great Bear|-121|66|Canada (BSARW, north to south)
lk|W|*Great Slave|-114|61.5|Canada
lk|W|*Athabasca|-109|59.1|Canada
lk|W|*Winnipeg|-97.5|52.1|Canada
lk|W|*Superior|-87.5|47.7|Largest freshwater lake by area; HOMES
lk|W|*Michigan|-87|44|Only Great Lake wholly in USA; Chicago
lk|W|*Huron|-82.5|45|Joined to Superior by Soo Canal
lk|W|*Erie|-81|42.2|Detroit, car industry; Welland Canal to Ontario
lk|W|*Ontario|-77.9|43.7|Smallest Great Lake
lk|W|*Great Salt Lake|-112.5|41.2|USA
dm|W|*Hoover|-114.74|36.02|Colorado; also called Boulder Dam
st|W|*Davis Strait|-58|66|Baffin Island–Greenland; Labrador Sea + Baffin Bay
st|W|*Hudson Strait|-70|62.5|Baffin Island–Ungava; Labrador Sea + Hudson Bay
st|W|*Florida Strait|-80|24|USA–Cuba; Sargasso Sea + Gulf of Mexico
st|W|*Yucatan Channel|-85.5|21.8|Mexico–Cuba; Gulf of Mexico + Caribbean
st|W|*Juan de Fuca|-124|48.3|USA–Canada
st|W|*Bering Strait|-169|65.8|Alaska–Russia; Pacific + Arctic
st|W|*Hudson Bay|-85|60|Canada
st|W|*Gulf of Mexico|-90|25|USA, Mexico|United States of America;Mexico;Cuba
st|W|*Gulf of California|-111|27|West Mexico
ci|W|*Baffin Island|-72|68|Canada; large Arctic island
ci|W|*Victoria Island|-110|71|Canada; Arctic island
ci|W|*Ottawa|-75.7|45.4|Canada’s capital
ci|W|*Toronto|-79.4|43.7|Canada’s biggest city
cb|W|*Belize|-88.7|17.2|Central America; Caribbean coast|Belize
cb|W|*Canada|-100|58|Ottawa; Great Lakes with USA|Canada
cb|W|*United States|-98|39|Great Lakes; Gulf of Mexico|United States of America
mt|W|*Alps|9|46.5|Mont Blanc
mt|W|*Caucasus|44|42.5|Europe–Asia boundary, between Black and Caspian Sea
mt|W|*Urals|59|58|Europe–Asia boundary; Russia
mt|W|*Dinaric Alps|17.5|44|Balkans
mt|W|*Pindus|21.2|39.7|Greece
pk|W|*Elbrus|42.44|43.35|Highest in Europe; Caucasus
rv|W|*Thames|-0.9|51.5|London
rv|W|*Seine|2.5|48.6|Paris
rv|W|*Rhine|8|50.5|From Alps; rift valley between Black Forest and Vosges; North Sea; busiest waterway
rv|W|*Elbe|11|52|Hamburg port; North Sea
rv|W|*Oder|15|52|Germany–Poland; Baltic Sea
rv|W|*Vistula|20.5|52|Poland, Warsaw; Baltic Sea
rv|W|*Danube|20|45|From Black Forest (Germany); 10 countries; Black Sea|Germany;Austria;Slovakia;Hungary;Croatia;Serbia;Romania;Bulgaria;Moldova;Ukraine
rv|W|*Po|10.5|45|Italy; Lombardy plain; Ganga of Italy
rv|W|*Tiber|12.4|42|Rome
rv|W|*Tagus|-5|39.7|Spain + Portugal
rv|W|*Ebro|-0.5|41.5|Spain; Mediterranean
rv|W|*Volga|46|51|Longest river of Europe; Valdai Hills; Caspian Sea
st|W|*Danish Strait|11|56|Baltic + North Sea
st|W|*Dover|1.4|51|UK–France; North Sea + Atlantic
st|W|*Gibraltar|-5.6|36|Atlantic + Alboran Sea; Spain–Morocco
st|W|*Bonifacio|9.2|41.3|Corsica (France)–Sardinia (Italy)
st|W|*Messina|15.6|38.2|Tyrrhenian + Ionian; Italy–Sicily
st|W|*Dardanelles|26.4|40.2|Marmara + Aegean; Europe–Asia (Turkey)
st|W|*Bosporus|29.05|41.1|Marmara + Black Sea; Europe–Asia (Turkey)
st|W|*Kerch|36.6|45.3|Azov + Black Sea; Crimea–Russia
st|W|*Black Sea|34.5|43.3|GBUTRR: Georgia, Bulgaria, Ukraine, Turkey, Russia, Romania|Georgia;Bulgaria;Ukraine;Turkey;Russia;Romania
st|W|*Baltic Sea|19|58|Estonia, Latvia, Lithuania, Poland, Germany (also Sweden, Finland, Denmark, Russia)|Estonia;Latvia;Lithuania;Poland;Germany;Sweden;Finland;Denmark;Russia
st|W|*North Sea|3|56|Eastern UK, Norway (also Denmark, Germany, Netherlands, Belgium, France)|United Kingdom;Norway;Denmark;Germany;Netherlands;Belgium;France
st|W|*Adriatic Sea|15.5|43|Italy–Croatia|Italy;Slovenia;Croatia;Bosnia and Herz.;Montenegro;Albania
st|W|*Aegean Sea|25.2|38.8|Greece–Turkey
st|W|*Mediterranean Sea|18|35|Countries around it are a favourite question|Spain;France;Italy;Slovenia;Croatia;Bosnia and Herz.;Montenegro;Albania;Greece;Turkey;Syria;Lebanon;Israel;Palestine;Egypt;Libya;Tunisia;Algeria;Morocco;Malta;Cyprus
st|W|*Red Sea|38|20|Africa–Arabia; Suez to Bab-el-Mandeb|Egypt;Sudan;Eritrea;Saudi Arabia;Yemen;Jordan;Israel;Djibouti
st|W|Persian Gulf|51.5|27|Gulf between Iran and Arabia|Iran;Iraq;Kuwait;Saudi Arabia;Bahrain;Qatar;United Arab Emirates
is|W|*Balearic Islands|2.9|39.6|Spain (Mallorca)
is|W|*Corsica|9.1|42.2|France
is|W|*Sardinia|9|40|Italy
is|W|*Sicily|14|37.6|Italy
cb|W|*Spain|-3.7|40.2|Catalonia; Balearic Islands|Spain
cb|W|*France|2.5|46.6|Corsica; Normandy|France
cb|W|*Italy|12.5|42.8|Sardinia, Sicily|Italy
cb|W|*Croatia|16|45.2|Adriatic coast|Croatia
cb|W|*Albania|20.1|41.1|Adriatic coast|Albania
cb|W|*Hungary|19.4|47|Landlocked; Danube|Hungary
cb|W|*Switzerland|8.2|46.8|Liechtenstein, between Austria and Switzerland, is double landlocked|Switzerland
cb|W|*Denmark|9.5|56|Danish straits|Denmark
cb|W|*Norway|9|61|North Sea|Norway
cb|W|*Finland|26|63.5|Gulf of Bothnia|Finland
cb|W|*Ukraine|31.5|49|Black Sea and Azov Sea coast; in the news: Crimea, Donetsk, Luhansk, Zaporizhzhia, Kherson, Mariupol|Ukraine
cb|W|*Turkey|35|39|Europe–Asia; Black Sea, Aegean, Mediterranean; Bosporus, Dardanelles|Turkey
nw|W|*Catalonia|1.5|41.8|Region of Spain
nw|W|*Normandy|-0.4|49|Region of France
nw|W|*Crimea|34.2|45.3|Peninsula in the Black Sea; Ukrainian territory, under Russian control since 2014
nw|W|*Donetsk|37.8|48|Eastern Ukraine
nw|W|*Luhansk|39.3|48.6|Eastern Ukraine
nw|W|*Zaporizhzhia|35.1|47.8|Ukraine
nw|W|*Kherson|32.6|46.6|Ukraine
nw|W|*Mariupol|37.5|47.1|Ukraine; Sea of Azov port
nw|W|*Odesa|30.7|46.5|Ukraine; Black Sea port
nw|W|*Kharkiv|36.2|50|Ukraine
nw|W|*Mindanao|125|7.5|Philippines
nw|W|*Oromia|38|8|Region of Ethiopia
nw|W|*Amhara|38|11.5|Region of Ethiopia
nw|W|*Cabo Delgado|39.5|-12.5|Province of Mozambique
nw|W|*Anatolia|33|39|Asian part of Turkey
nw|W|*Aleppo|37.16|36.2|Syria
nw|W|*Kirkuk|44.4|35.47|Iraq
nw|W|*Mosul|43.1|36.34|Iraq
nw|W|*Mazar-i-Sharif|67.1|36.7|Afghanistan
nw|W|*Golan Heights|35.8|33|Disputed area between Syria and Israel (Israeli-occupied)
nw|W|*Gaza Strip|34.4|31.4|Palestinian territory
nw|W|*West Bank|35.3|32|Palestinian territory; near the Dead Sea
nw|W|*Jerusalem|35.2|31.77|Claimed as capital by both Israel and Palestine
nw|W|*Tel Aviv|34.78|32.08|Israel; old capital and embassies
mt|W|*Taurus|35|37|Turkey
mt|W|*Zagros|47|33.5|Iran
mt|W|*Elburz|52|36|Iran
mt|W|*Hindu Kush|70|35.5|Afghanistan
mt|W|*Pamir|73|38.5|Tajikistan
mt|W|*Tien Shan|80|42|Kyrgyzstan–China
mt|W|*Altai|89|49|Mongolia–China border
mt|W|*Kunlun|85|36|China
mt|W|*Arakan Yoma|94.5|20|Myanmar
mt|W|*Sulaiman & Kirthar|68|29|Pakistan
mt|W|Himalayas|84|28.5|Young fold mountains; Everest
pk|W|Everest|86.93|27.99|Highest peak in the world; Nepal–China
pk|W|*Mayon|123.69|13.26|Philippines; volcano
pk|W|*Taal|121|14|Philippines; volcano
pk|W|*Pinatubo|120.35|15.13|Philippines; 1991 eruption
pk|W|*Sinabung|98.39|3.17|Sumatra; volcano
pk|W|*Krakatau|105.42|-6.1|Indonesia; volcano
pl|W|*Anatolian Plateau|34|39|Turkey
pl|W|*Shan Plateau|97|22|Myanmar (Shan = mountain in China)
pl|W|Tibetan Plateau|88|33.5|Highest and largest plateau
ds|W|*Negev|34.9|30.6|Israel
ds|W|*Nefud|40|28.5|Saudi Arabia
ds|W|*Rub’ al Khali|51|20|Saudi Arabia
ds|W|*Dasht-e Kavir|54|34.5|Iran
ds|W|*Dasht-e Lut|59|31|Iran
ds|W|*Kyzylkum|64|42|Uzbekistan
ds|W|*Karakum|58|40|Turkmenistan
ds|W|*Taklamakan|83|39|China
ds|W|*Gobi|105|43|Mongolia–China
lk|W|*Caspian Sea|51|42|TARIK: Turkmenistan, Azerbaijan, Russia, Iran, Kazakhstan|Turkmenistan;Azerbaijan;Russia;Iran;Kazakhstan
lk|W|*Aral Sea|60|45|Uzbekistan–Kazakhstan; drying
lk|W|*Balkhash|74|46.5|Kazakhstan
lk|W|*Baikal|108|53.5|Deepest lake; Russia
lk|W|*Dead Sea|35.5|31.5|Israel–Jordan
lk|W|*Van|43|38.6|Turkey
lk|W|*Urmia|45.4|37.6|Iran
rv|W|*Syr Darya|66|45|KKUTS: Kazakhstan, Kyrgyzstan, Uzbekistan, Tajikistan; Aral Sea|Kazakhstan;Kyrgyzstan;Uzbekistan;Tajikistan
rv|W|*Amu Darya|62|40|Uzbekistan, Afghanistan, Turkmenistan, Tajikistan; Aral Sea|Uzbekistan;Afghanistan;Turkmenistan;Tajikistan
rv|W|*Ob|75|62|Russia; Gulf of Ob
rv|W|*Lena|120|66|Russia; Laptev Sea
rv|W|*Amur|130|50|Russia–China border
rv|W|*Hwang Ho|110|36|China
rv|W|*Yangtze|112|30.5|Longest river in Asia
rv|W|*Si Kiang|112|23.2|China
rv|W|*Mekong|105|15|South-east Asia; South China Sea|China;Myanmar;Laos;Thailand;Cambodia;Vietnam
rv|W|*Irrawaddy|95.5|19|Myanmar
rv|W|*Salween|98|20|Myanmar
rv|W|*Chao Phraya|100.5|15|Thailand
rv|W|*Tigris|44|34|Iraq
rv|W|*Euphrates|40|35|Syria, Iraq
st|W|*Tartary Strait|141.5|50.5|Russia–Sakhalin; Okhotsk + Japan Sea
st|W|*La Pérouse (Soya)|142|45.7|Hokkaido–Sakhalin
st|W|*Korea Strait|129.5|34|South Korea–Japan
st|W|*Taiwan Strait|119.5|24.5|China–Taiwan; East China + South China Sea
st|W|*Luzon Strait|120.8|20.5|Taiwan–Philippines
st|W|*Sunda Strait|105.8|-6|Sumatra–Java
st|W|*Malacca|101|2.5|Malaysia–Indonesia
st|W|*Palk Strait|79.5|9.8|India–Sri Lanka
st|W|*Hormuz|56.5|26.5|Oman–Iran; Persian Gulf + Gulf of Oman
cb|W|*Israel|34.9|31.1|Mediterranean coast; Gaza Strip, West Bank and Golan Heights nearby|Israel
cb|W|*Syria|38.5|35|Aleppo|Syria
cb|W|*Iraq|43.7|33|Kirkuk, Mosul|Iraq
cb|W|*Jordan|36.5|31|Dead Sea; borders Israel and the West Bank|Jordan
cb|W|*Lebanon|35.9|33.9|Mediterranean coast|Lebanon
cb|W|*Yemen|47.5|15.8|Bab-el-Mandeb|Yemen
cb|W|*Afghanistan|66|33.8|Landlocked; Mazar-i-Sharif|Afghanistan
cb|W|*Azerbaijan|47.5|40.3|Caspian Sea|Azerbaijan
cb|W|*Kazakhstan|67|48|Largest landlocked country; Caspian and Aral Sea; KKTTU: Kazakhstan, Kyrgyzstan, Tajikistan, Turkmenistan, Uzbekistan|Kazakhstan
cb|W|*Philippines|122|12.5|Mindanao; Luzon Strait|Philippines
cb|W|*Malaysia|102|4.2|Strait of Malacca|Malaysia
cb|W|*Indonesia|113|-1|Sunda Strait|Indonesia
cb|W|*Maldives|73.4|3.2|Eight Degree Channel|Maldives
mt|W|*Great Dividing Range|148|-30|East Australia
mt|W|*MacDonnell Range|133|-23.7|Central Australia
pk|W|*Mt Kosciuszko|148.26|-36.46|Highest in Australia
ds|W|*Great Sandy|125|-21|Australia
ds|W|*Gibson|126|-24.5|Australia
ds|W|*Great Victoria|127|-29|Australia
ds|W|*Tanami|130|-20|Australia
ds|W|*Simpson|137|-25|Australia
ds|W|*Sturt Stony|141|-28.5|Australia
rv|W|*Murray|143|-34|Murray and Darling join; both rise in the Great Dividing Range
rv|W|*Darling|145|-31|Joins the Murray
lk|W|*Eyre|137.4|-28.4|Australia; largest lake
lk|W|*Disappointment|122.7|-23.5|Western Australia
gl|W|*Downs|150|-28|Temperate grassland
st|W|*Torres Strait|142|-10.5|Australia–New Guinea
st|W|*Bass Strait|146|-39.7|Australia–Tasmania
ci|W|*Great Barrier Reef|146|-18|Off Queensland
cb|W|*Australia|134|-25|Six states and their capitals in your notes|Australia
ex|I|*Kanyakumari|77.54|8.08|Southern tip of the mainland; 8°4′N
ex|I|*Indira Point|93.83|6.75|Southernmost point of India; Great Nicobar
ex|I|*Kibithu|97|28.2|Eastern extreme; Arunachal Pradesh; 97°25′E
ex|I|*Sir Creek|68.2|23.9|Western extreme; Gujarat; 68°7′E
mt|I|Karakoram|77|35.5|Trans-Himalaya; Siachen
mt|I|Pir Panjal|75.3|33.4|Outer Himalaya; Banihal pass
mt|I|Shivalik|77.8|30.2|Outer Himalaya
mt|I|Aravalli|74|25.5|Oldest fold mountains; Guru Shikhar
mt|I|Vindhya|77.5|23.3|North of the Narmada
mt|I|Satpura|78|22.2|Between Narmada and Tapti
mt|I|Western Ghats|75.3|14|Sahyadri; Anamudi; UNESCO site
mt|I|Eastern Ghats|80|17|Discontinuous; Mahendragiri
mt|I|Nilgiris|76.7|11.4|Western + Eastern Ghats meet
mt|I|*Garo Hills|90.3|25.5|Meghalaya; Nokrek is the highest peak (Nokrek biosphere reserve)
mt|I|*Khasi Hills|91.7|25.4|Meghalaya; Mawsynram, highest rainfall
mt|I|Mikir Hills|93.2|26|Assam
mt|I|Patkai|95.5|27|Arunachal–Myanmar border
mt|I|Nallamala|78.9|15.8|Srisailam; Eastern Ghats; AP–Telangana
mt|I|Mahadeo Hills|78.4|22.5|Pachmarhi; Madhya Pradesh
pk|I|Kangchenjunga|88.15|27.7|Highest in India; Sikkim
pk|I|Nanda Devi|79.97|30.38|Uttarakhand; 7,816 m
pk|I|Anamudi|77.07|10.17|Highest in peninsular India; Kerala
pk|I|Doddabetta|76.74|11.4|Nilgiris; Tamil Nadu
pk|I|Guru Shikhar|72.78|24.65|Highest in Aravalli; Rajasthan
pl|I|Deccan Plateau|77|17|Peninsular India
pl|I|Chota Nagpur|85|23.3|Jharkhand; minerals
pl|I|Meghalaya Plateau|91.5|25.5|Garo–Khasi–Jaintia hills
rg|I|Baghelkhand|81.5|24.2|Madhya Pradesh
rg|I|Bundelkhand|79|25.3|Uttar Pradesh–Madhya Pradesh; Khajuraho
rg|I|Vidarbha|78.5|20.8|Maharashtra; Nagpur
rg|I|Malwa|76|23.5|Madhya Pradesh; Ujjain
rg|I|Rayalaseema|78.5|14.5|Andhra Pradesh; Tirupati
ds|I|Thar|71.5|27|Rajasthan; largest hot desert of India
ds|I|Rann of Kutch|70|23.8|Gujarat; salt marsh
rv|I|Ganga|80|26|Gangotri; Devprayag; Bay of Bengal
rv|I|Yamuna|78|27.5|Yamunotri; joins Ganga at Prayagraj
rv|I|Brahmaputra|93|26.5|Tsangpo (Tibet); Dihang; Assam
rv|I|*Dibang|95.8|28.4|Brahmaputra tributary; Arunachal Pradesh
rv|I|*Lohit|96.2|28|Brahmaputra tributary; Arunachal Pradesh
rv|I|*Kameng|92.9|27.2|Brahmaputra tributary; Arunachal Pradesh
rv|I|Subansiri|94.2|27.5|Brahmaputra tributary; Arunachal–Assam
rv|I|Barak|92.8|24.8|Manipur–Assam; flows into Bangladesh
rv|I|Indus|76.7|34.1|Tibet to Ladakh to Pakistan
rv|I|Godavari|79.5|18.8|Longest peninsular river
rv|I|Krishna|78|16.3|Mahabaleshwar; Bay of Bengal
rv|I|*Tungabhadra|76.5|15.3|Krishna tributary; Hampi
rv|I|*Bhima|75.3|17.7|Krishna tributary; Pandharpur (Chandrabhaga)
rv|I|*Kaveri|77.5|12|Talakaveri; Tiruchirappalli
rv|I|Mahanadi|83|21|Chhattisgarh–Odisha; Hirakud
rv|I|Narmada|76|22.5|Amarkantak; flows west
rv|I|Tapti|74.5|21.2|Flows west
lk|I|Chilika|85.3|19.7|Odisha; largest brackish lagoon
lk|I|Wular|74.55|34.35|J&K; freshwater lake
lk|I|Sambhar|75|26.95|Rajasthan; largest inland salt lake
lk|I|*Loktak|93.8|24.5|Manipur; floating phumdis; Keibul Lamjao
lk|I|Vembanad|76.4|9.6|Kerala; Ramsar site
lk|I|*Pulicat|80.15|13.6|Shared by Andhra Pradesh and Tamil Nadu; lagoon
lk|I|Pangong Tso|78.65|33.75|Ladakh; India–China
dm|I|Bhakra|76.43|31.41|Sutlej; Himachal Pradesh
dm|I|Tehri|78.48|30.38|Bhagirathi; tallest dam in India
dm|I|Sardar Sarovar|73.75|21.83|Narmada; Gujarat
dm|I|Hirakud|83.87|21.53|Mahanadi; Odisha
dm|I|Nagarjuna Sagar|79.31|16.57|Krishna; Telangana–AP
dm|I|Mettur|77.8|11.8|Kaveri; Tamil Nadu
dm|I|Gandhi Sagar|75.55|24.7|Chambal; Madhya Pradesh
dm|I|Indira Sagar|76.47|22.28|Narmada; Madhya Pradesh
dm|I|Koyna|73.75|17.4|Maharashtra
dm|I|Farakka|87.92|24.8|Ganga barrage; West Bengal
dm|I|Maithon|86.82|23.78|Barakar; Jharkhand
ps|I|*Zoji La|75.47|34.28|Srinagar–Leh
ps|I|*Banihal|75.2|33.5|Jammu–Srinagar
ps|I|*Khardung La|77.6|34.28|Leh–Nubra
ps|I|*Karakoram Pass|77.83|35.51|Ladakh–Xinjiang
ps|I|*Rohtang|77.25|32.37|Manali–Lahaul-Spiti
ps|I|*Bara-lacha La|77.42|32.76|Manali–Leh road
ps|I|*Shipki La|78.73|31.82|Himachal–Tibet; Sutlej enters India
ps|I|*Mana|79.42|30.88|Uttarakhand–Tibet
ps|I|*Lipulekh|81.03|30.23|Uttarakhand–Tibet; Kailash route
ps|I|*Nathu La|88.83|27.39|Sikkim–Tibet
ps|I|*Sela|92.1|27.5|Arunachal Pradesh; Tawang
ps|I|Thal Ghat|73.47|19.64|Mumbai–Nashik
ps|I|Bhor Ghat|73.38|18.76|Mumbai–Pune
ps|I|Pal Ghat|76.65|10.78|Kerala–Tamil Nadu gap
pt|I|Kandla|70.22|23.03|Gujarat; tidal port
pt|I|Mumbai|72.85|18.95|Natural harbour
pt|I|JNPT|72.95|18.95|Major container port
pt|I|Mormugao|73.8|15.4|Goa; iron ore
pt|I|New Mangalore|74.81|12.93|Karnataka
pt|I|Kochi|76.27|9.97|Kerala; natural harbour
pt|I|Vizhinjam|76.99|8.38|Kerala; transshipment port; in the news
pt|I|Tuticorin|78.19|8.76|Tamil Nadu
pt|I|Chennai|80.3|13.1|Artificial harbour
pt|I|Visakhapatnam|83.3|17.69|Andhra Pradesh
pt|I|Paradip|86.67|20.26|Odisha
pt|I|Haldia|88.1|22.03|West Bengal; Hooghly
is|I|*Palk Strait|79.5|9.8|India–Sri Lanka
is|I|*Ten Degree Channel|92.5|10|Andaman and Nicobar islands
is|I|*Duncan Passage|92.8|10.9|South and Little Andaman
is|I|*Nine Degree Channel|73|9.3|Lakshadweep
is|I|*Eight Degree Channel|73.2|8|Minicoy–Maldives
is|I|Barren Island|93.86|12.28|Active volcano; Andaman
is|I|*Majuli|94.2|27|Biggest riverine island; Assam
pa|I|*Nokrek|90.3|25.5|Meghalaya; Garo Hills
pa|I|*Namdapha|96.4|27.5|Arunachal Pradesh; Patkai
pa|I|*Keibul Lamjao|93.8|24.5|Manipur; floating national park
pa|I|Kaziranga|93.4|26.6|Assam; one-horned rhino
pa|I|Manas|91|26.7|Assam
pa|I|Sundarbans|89|21.9|West Bengal; mangroves
pa|I|Gir|70.8|21.1|Gujarat; Asiatic lion
pa|I|Jim Corbett|78.9|29.5|Uttarakhand
pa|I|Ranthambore|76.5|26|Rajasthan
pa|I|Periyar|77.2|9.5|Kerala
pa|I|Silent Valley|76.45|11.1|Kerala
pa|I|Simlipal|86.3|21.8|Odisha
pa|I|Kanha|80.6|22.3|Madhya Pradesh
cb|W|*Kyrgyzstan|74.5|41.5|Landlocked (KKTTU); Bishkek|Kyrgyzstan
cb|W|*Tajikistan|71|38.8|Landlocked (KKTTU); Dushanbe|Tajikistan
cb|W|*Turkmenistan|59.5|39.5|Landlocked (KKTTU); Karakum; Ashgabat|Turkmenistan
cb|W|*Uzbekistan|64|41.5|Landlocked (KKTTU); Tashkent|Uzbekistan
cb|W|*Laos|102.5|19.8|Landlocked; borders Myanmar, China, Vietnam, Cambodia, Thailand|Laos
cb|W|*Japan|138|37|Main islands: Hokkaido, Honshu (largest), Shikoku (smallest), Kyushu|Japan
cb|W|*Mongolia|103|46.8|Landlocked; Gobi|Mongolia
is|W|*Sakhalin|142.8|50.5|Island of Russia
is|W|*Luzon|121|16|Largest island of the Philippines; Manila
nw|W|*Kuril Islands|148|45.5|Disputed between Japan and Russia
nw|W|*Kamchatka|159|56|Peninsula in Russia’s far east
mt|I|Himalayas|84|28.6|Young fold mountains; three parallel ranges: Great Himalaya (Himadri), Lesser Himalaya (Himachal), Outer Himalaya (Shivalik); Kanchenjunga is the highest peak in India
mt|W|Pyrenees|0.7|42.7|France–Spain border; Andorra lies in the range|France;Spain
mt|W|Apennines|12.5|43.4|Backbone of the Italian peninsula|Italy
mt|W|Carpathians|24.8|47.7|Arc through Slovakia, Poland, Ukraine, Romania|Slovakia;Poland;Ukraine;Romania
mt|W|Scandinavian Mountains|14.7|66|Norway–Sweden border|Norway;Sweden
mt|W|Sierra Nevada|-119|37.5|California, USA
mt|W|Cascade Range|-121.7|46.5|Pacific North-west of USA and Canada; volcanic peaks
mt|W|Brooks Range|-150|68.5|Northern Alaska
mt|W|Sierra Madre Occidental|-106.5|26.5|Western Mexico
mt|W|Sierra Madre Oriental|-99.7|24.5|Eastern Mexico`;
