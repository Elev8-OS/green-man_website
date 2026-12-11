// Zweisprachigkeit (DE/EN): Wörterbuch für Seite, Client-Skript und API-Antworten.
// Die Seite selbst wird auf Deutsch gerendert und für /en/ nachträglich übersetzt.

export type Lang = "de" | "en";

export const DE_PATH = "/de/firmenunterkuenfte-wolfsburg/";
export const EN_PATH = "/en/corporate-accommodation-wolfsburg/";
const BASE = "https://www.green-man.de";

const MONTHS_EN = ["January", "February", "March", "April", "May", "June", "July", "August", "September", "October", "November", "December"];
const MONTHS_DE = ["Januar", "Februar", "März", "April", "Mai", "Juni", "Juli", "August", "September", "Oktober", "November", "Dezember"];

// ---- HTML-Texte (roh ersetzt, lange zuerst) ----
const H: Array<[string, string]> = [
  ["Unterkünfte für Bau- und Projektteams in Wolfsburg: Arbeitsort, Personen und Schlafzimmer eingeben und passende Kombinationen mit Totalpreis erhalten. Jetzt anfragen.", "Accommodation for construction and project teams in Wolfsburg: enter workplace, people and bedrooms and get matching combinations with the total price. Enquire now."],
  ["Firmenunterkünfte Wolfsburg: Unterkünfte für Bau- und Projektteams | Green Man", "Corporate accommodation Wolfsburg: housing for construction and project teams | Green Man"],
  ["Unterkünfte für Bau- und Projektteams in Wolfsburg | Green Man", "Accommodation for construction and project teams in Wolfsburg | Green Man"],
  ["Passende Teamunterkünfte in Wolfsburg mit Schlafzimmern, Parkplätzen und Totalpreis.", "Suitable team accommodation in Wolfsburg with bedrooms, parking and the total price."],
  ["Unterkünfte für Bau- und Projektteams in Wolfsburg", "Accommodation for construction and project teams in Wolfsburg"],
  ["Unterkünfte für Teams in Wolfsburg", "Accommodation for teams in Wolfsburg"],
  ["Firmenunterkunft, Teamunterkunft, Monteurunterkunft", "Corporate accommodation, team accommodation, accommodation for installation crews"],
  ["Sie nennen uns Arbeitsort, Teamgröße und Schlafzimmer. Wir zeigen Ihnen passende Unterkünfte aus unseren", "Tell us your workplace, team size and bedrooms. We show you suitable accommodation from our"],
  ["Apartments und Häusern in Wolfsburg, mit Totalpreis.", "apartments and houses in Wolfsburg, with the total price."],
  ["Apartments und Häuser in Wolfsburg", "Apartments and houses in Wolfsburg"],
  ["Gästeplätze insgesamt", "guest places in total"],
  ["vom Vermieter Green Man, ohne Zwischenhändler", "from the landlord Green Man, no middlemen"],
  ["pro Person und Nacht bei voller Belegung. Beispiel: 4 Wochen ab", "per person per night at full occupancy. Example: 4 weeks from"],
  ["Geben Sie Ihren Arbeitsort und Ihren Bedarf ein. Der Finder wählt aus den freien Unterkünften die beste Kombination aus Nähe zum Arbeitsort und möglichst voller Belegung und zeigt den Totalpreis.", "Enter your workplace and your needs. From the available accommodation, the finder picks the best combination of proximity to your workplace and fullest occupancy, and shows the total price."],
  ["Arbeitsort (Adresse oder Ort) *", "Workplace (address or place) *"],
  ["z. B. Volkswagen Werk Wolfsburg", "e.g. Volkswagen plant Wolfsburg"],
  ["Einzelzimmer: jede Person ein eigenes Schlafzimmer", "Single rooms: each person gets their own bedroom"],
  ["Einzelbetten nötig: jede Person ein eigenes Bett", "Single beds needed: each person gets their own bed"],
  ["Karte: grüne Punkte sind unsere Unterkünfte. Nach der Suche sind die vorgeschlagenen Unterkünfte gelb, Ihr Arbeitsort ist dunkel.", "Map: green dots are our accommodation. After a search the proposed accommodation is yellow and your workplace is dark."],
  ["Die Karte lädt Kartendaten von OpenStreetMap. Dabei wird Ihre IP-Adresse an diesen Dienst übertragen.", "The map loads map data from OpenStreetMap. Your IP address is transmitted to this service."],
  ["Karte der Unterkünfte", "Map of the accommodation"],
  ["Alle Teamunterkünfte in Wolfsburg", "All team accommodation in Wolfsburg"],
  ["Green Man vermietet", "Green Man rents out"],
  ["Apartments und Häuser in Wolfsburg. Tippen Sie auf eine Unterkunft für alle Fotos, Ausstattung, Beschreibung und den Preis für Ihren Zeitraum.", "apartments and houses in Wolfsburg. Tap an accommodation for all photos, amenities, description and the price for your dates."],
  ["Unterkünfte filtern", "Filter accommodation"],
  ["Bis 4 Personen", "Up to 4 people"],
  ["5 bis 8 Personen", "5 to 8 people"],
  ["Ab 9 Personen", "9 or more people"],
  ["Größte zuerst", "Largest first"],
  ["Kleinste zuerst", "Smallest first"],
  ["Name A bis Z", "Name A to Z"],
  ["Weitere Unterkünfte anzeigen", "Show more accommodation"],
  ["So läuft die Anfrage", "How the enquiry works"],
  ["1. Bedarf eingeben", "1. Enter your needs"],
  ["Arbeitsort, Personen, Schlafzimmer, Zeitraum.", "Workplace, people, bedrooms, dates."],
  ["2. Vorschlag wählen", "2. Choose a proposal"],
  ["Sie sehen die besten Kombinationen mit Totalpreis.", "You see the best combinations with the total price."],
  ["3. Anfrage senden", "3. Send your enquiry"],
  ["Wir bestätigen und organisieren den Einzug zum gewünschten Termin.", "We confirm and organise the move-in for your date."],
  ["Vier Angaben reichen. Ein ungefährer Zeitraum wie „ab April 2027, ca. acht Wochen“ genügt. Haben Sie oben einen Vorschlag oder eine Unterkunft gewählt, ist sie hier schon eingetragen.", "Four details are enough. An approximate period such as “from April 2027, about eight weeks” will do. If you picked a proposal or an accommodation above, it is already entered here."],
  ["z. B. ab April 2027, ca. acht Wochen", "e.g. from April 2027, about eight weeks"],
  ["Zeitraum (ungefähr) *", "Period (approximate) *"],
  ["Weitere Angaben (optional)", "More details (optional)"],
  ["Parkplätze für Fahrzeuge", "Parking for vehicles"],
  ["Getrennte Schlafzimmer", "Separate bedrooms"],
  ["Anzahl Fahrzeuge", "Number of vehicles"],
  ["Nicht ausfüllen", "Do not fill in"],
  ["Mit dem Absenden stimmen Sie der Verarbeitung Ihrer Angaben laut", "By submitting you agree to the processing of your details according to the"],
  ["Datenschutzerklärung</a> zu.", "privacy policy</a>."],
  ["Lieber direkt sprechen?", "Prefer to talk directly?"],
  ["oder anrufen:", "or call:"],
  ["Häufige Fragen zu Teamunterkünften in Wolfsburg", "Frequently asked questions about team accommodation in Wolfsburg"],
  ["Wie finde ich die passende Unterkunft für mein Team in Wolfsburg?", "How do I find the right accommodation for my team in Wolfsburg?"],
  ["Im Unterkunftsfinder auf dieser Seite geben Sie Arbeitsort, Personenzahl, Schlafzimmer und Zeitraum ein. Wir schlagen Ihnen die besten Kombinationen aus freien Unterkünften mit Totalpreis vor.", "In the accommodation finder on this page you enter workplace, number of people, bedrooms and dates. We propose the best combinations of available accommodation with the total price."],
  ["Wonach wählt der Finder die Unterkünfte aus?", "How does the finder choose the accommodation?"],
  ["Nach Nähe zum Arbeitsort, möglichst voller Belegung der Wohnungen und Verfügbarkeit im gewählten Zeitraum. Auf Wunsch berücksichtigt er Parkplätze.", "By proximity to the workplace, the fullest possible occupancy of the apartments and availability in the chosen period. On request it takes parking into account."],
  ["Ist der angezeigte Totalpreis verbindlich?", "Is the total price shown binding?"],
  ["Der Totalpreis stammt aus unserem Buchungssystem für den gewählten Zeitraum und die Personenzahl. Verbindlich wird er mit unserer Bestätigung.", "The total price comes from our booking system for the chosen period and number of people. It becomes binding with our confirmation."],
  ["Muss ich genaue Daten angeben?", "Do I have to give exact dates?"],
  ["Für die Preisberechnung braucht der Finder Einzug und Auszug. In der Anfrage reicht ein ungefährer Zeitraum wie „ab April 2027, ca. acht Wochen“.", "For the price calculation the finder needs move-in and move-out dates. In the enquiry an approximate period such as “from April 2027, about eight weeks” is enough."],
  ["Gibt es Einzelzimmer, Einzelbetten und Parkplätze?", "Are there single rooms, single beds and parking?"],
  ["Ja. Pro Unterkunft sehen Sie Schlafzimmer, Betten und Parkmöglichkeiten. Mit den Haken „Einzelzimmer“ und „Einzelbetten“ erhält jede Person ein eigenes Schlafzimmer und ein eigenes Bett. Anzahl und Lage der Parkplätze bestätigen wir bei der Anfrage.", "Yes. For each accommodation you see bedrooms, beds and parking options. With the ticks “Single rooms” and “Single beds” each person gets their own bedroom and their own bed. We confirm the number and location of parking spaces with your enquiry."],
  ["Für wen sind die Unterkünfte gedacht?", "Who is the accommodation for?"],
  ["Für Bau- und Projektteams in Wolfsburg, besonders für Bauleiter und Disponenten, die Unterkünfte für mehrere Personen organisieren.", "For construction and project teams in Wolfsburg, especially for site managers and dispatchers who organise accommodation for several people."],
  ["Für Bauleiter und Disponenten", "For site managers and dispatchers"],
  ["Für Ingenieur- und Montageteams", "For engineering and installation teams"],
  ["Für Handwerksbetriebe", "For trade businesses"],
  ["Für Monteurteams", "For installation crews"],
  ["Für Projektteams", "For project teams"],
  ["Für Disponenten", "For dispatchers"],
  ["Unterkunft fürs Team anfragen", "Enquire about team accommodation"],
  ["Passende Unterkunft finden", "Find suitable accommodation"],
  ["Unterkunftsfinder", "Accommodation finder"],
  ["Fragen und Antworten", "Questions and answers"],
  ["Details und Fotos zu", "Details and photos of"],
  ["Hauptnavigation", "Main navigation"],
  [">Startseite<", ">Home<"],
  ["Vorschläge finden", "Find proposals"],
  ["Karte wird geladen …", "Loading map …"],
  ["Karte anzeigen", "Show map"],
  [">Totalpreis<", ">Total price<"],
  ["Schlafzimmer *", "Bedrooms *"],
  ["Personen *", "People *"],
  ["Einzug *", "Move-in *"],
  ["Auszug *", "Move-out *"],
  ["Firma *", "Company *"],
  ["E-Mail *", "Email *"],
  ["Teamgröße *", "Team size *"],
  ["Parkplatz benötigt", "Parking needed"],
  ["Parkplatz am Haus", "Parking at the property"],
  [">Ansprechperson<", ">Contact person<"],
  ["aria-label=\"Beispiele\"", "aria-label=\"Examples\""],
  [">Hauptbahnhof<", ">Main station<"],
  [">Nachricht<", ">Message<"],
  [">Telefon<", ">Phone<"],
  ["Unterkünfte", "Accommodation"],
  [">Anrufen<", ">Call<"],
  [">Anfragen<", ">Enquire<"],
  [">Anfrage<", ">Enquiry<"],
  [">Ablauf<", ">Process<"],
  [">Fragen<", ">Questions<"],
  [">Direkt<", ">Direct<"],
  ["Alle (", "All ("],
  ["Foto folgt", "Photo coming soon"],
];

// ---- Client-Skript: einfach gequotete Literale ----
const S: Array<[string, string]> = [
  [" Stellplätze", " parking spaces"], ["Parkplatz am Haus", "Parking at the property"], ["Parkplatz laut Objektdaten", "Parking per property data"],
  ["Parken in der Nähe", "Parking nearby"], [" von ", " of "], [" Unterkünften", " accommodations"],
  ["Keine Unterkunft mit diesen Filtern. Bitte Filter ändern.", "No accommodation matches these filters. Please change the filters."],
  ["Weitere Unterkünfte anzeigen (", "Show more accommodation ("], [" übrig)", " left)"],
  ["Unterkunft: ", "Accommodation: "], ["Gewählt: ", "Selected: "], ["Schließen", "Close"], ["Vorheriges Foto", "Previous photo"], ["Nächstes Foto", "Next photo"],
  ["Foto ", "Photo "], ["Wolfsburg · bis ", "Wolfsburg · up to "], ["bis ", "up to "], ["ab ", "from "], ["Personen", "People"], ["Fläche", "Area"], ["Parken", "Parking"],
  ["Schlafzimmer", "Bedrooms"], ["Betten", "Beds"], ["Details werden geladen …", "Loading details …"], ["Preis für Ihren Zeitraum", "Price for your dates"],
  ["Einzug", "Move-in"], ["Auszug", "Move-out"], ["Preis prüfen", "Check price"],
  ["Bitte Einzug ab heute und späteren Auszug wählen.", "Please choose a move-in from today and a later move-out."],
  ["Preis wird geprüft …", "Checking price …"], ["Das hat nicht geklappt.", "That did not work."], ["Frei. ", "Available. "],
  [" pro Person und Nacht, Total ", " per person per night, total "], [" für ", " for "], [" Nächte und ", " nights and "], [" Person.", " person."], [" Personen.", " people."],
  [" bis ", " to "], [" Pers., Total ", " pers., total "],
  ["In diesem Zeitraum leider nicht frei. Fragen Sie uns nach Alternativen.", "Not available for these dates, unfortunately. Ask us for alternatives."],
  ["Verfügbarkeit bitte direkt anfragen.", "Please ask us directly about availability."],
  ["Das hat nicht geklappt. Bitte erneut versuchen.", "That did not work. Please try again."],
  ["Diese Unterkunft anfragen", "Enquire about this accommodation"], [" · bis ", " · up to "],
  ["Bettwäsche und Handtücher inklusive", "Bed linen and towels included"], ["Kontaktloser Check-in", "Contactless check-in"],
  ["Gut zu wissen", "Good to know"], ["Die Unterkunft", "The accommodation"], ["Lage", "Location"], ["Schlafen", "Sleeping"],
  ["Anzahl und Lage der Parkplätze bestätigen wir bei der Anfrage.", "We confirm the number and location of parking spaces with your enquiry."],
  ["Weitere Angaben erhalten Sie gern auf Anfrage.", "Further details on request."], ["Karte wird geladen …", "Loading map …"], ["Karte anzeigen", "Show map"],
  [" Pers.)", " pers.)"], [" Nächte, Ø ", " nights, avg. "], [" km zu ", " km to "], ["Gewählter Vorschlag: ", "Selected proposal: "],
  ["Einzelbetten gewünscht.", "Single beds required."], [" · Einzelzimmer", " · single rooms"], [" · Einzelbetten", " · single beds"],
  [" pro Person und Nacht", " per person per night"], [" Nächte", " nights"], [" Unterkunft", " accommodation"], [" Unterkünfte", " accommodation"],
  [" Person", " person"], [" Personen", " people"], [" (geschätzt)", " (estimated)"], ["Parken auf Anfrage", "Parking on request"],
  ["Fotos und Details", "Photos and details"], ["Diesen Vorschlag anfragen", "Enquire about this proposal"],
  [" km zum Arbeitsort · ", " km to workplace · "], [" % Belegung", " % occupancy"], [" Schlafzimmer", " bedroom"], [" Schlafzimmern", " bedrooms"], [" belegt", " occupied"],
  ["Keine passende Kombination gefunden.", "No suitable combination found."],
  ["Bitte einen Einzug ab heute und einen späteren Auszug wählen.", "Please choose a move-in from today and a later move-out."],
  ["Arbeitsort wird gesucht …", "Finding workplace …"], ["Freie Unterkünfte werden geprüft …", "Checking available accommodation …"],
  ["Beste Kombinationen werden berechnet …", "Calculating the best combinations …"], ["Preise werden abgefragt …", "Retrieving prices …"], ["Gleich fertig …", "Almost done …"],
  ["Das sind unsere Vorschläge für ", "Here are our proposals for "], ["Dafür haben wir im Zeitraum keinen passenden Vorschlag.", "We have no suitable proposal for these dates."],
  ["Das hat nicht geklappt. Bitte versuchen Sie es erneut.", "That did not work. Please try again."], ["Wird gesendet …", "Sending …"],
  ["Danke, Ihre Anfrage ist eingegangen. Wir melden uns mit passenden Unterkünften.", "Thank you, we have received your enquiry. We will get back to you with suitable accommodation."],
  ["Das hat nicht geklappt. Bitte rufen Sie uns an: +49 5361 1811190", "That did not work. Please call us: +49 5361 1811190"],
  ["Wir messen mit Google, ob unsere Anzeigen Anfragen bringen. Das geschieht nur mit Ihrer Einwilligung. Details in der ", "We use Google to measure whether our ads lead to enquiries. This only happens with your consent. Details in the "],
  ["Datenschutzerklärung", "privacy policy"], ["Datenschutz", "Privacy"], ["Akzeptieren", "Accept"], ["Ablehnen", "Decline"], ["Arbeitsort", "Workplace"],
  ["Details ansehen", "View details"], ["Total ", "Total "],
];

export function translatePage(html: string): string {
  let o = html;
  // Zeiten
  o = o.replace(/'ab '\+d\.checkin\+' Uhr'/g, "'from '+d.checkin").replace(/'bis '\+d\.checkout\+' Uhr'/g, "'by '+d.checkout");
  // Zahlen + Einheit (Karten, Filter, Stats)
  o = o.replace(/Details und Fotos zu (.+?) ansehen/g, "Details and photos of $1");
  o = o.replace(/(\d+) Schlafzimmer(?!n)/g, (_m, n) => n + (n === "1" ? " bedroom" : " bedrooms"));
  o = o.replace(/\b1 Bett\b/g, "1 bed").replace(/(\d+) Betten/g, "$1 beds");
  o = o.replace(/(\d+) Stellplätze/g, "$1 parking spaces");
  o = o.replace(/(\d+) Pers\./g, "$1 pers.");
  o = o.replace(/bis (\d+) Personen/g, "up to $1 people").replace(/(\d+) Personen\b/g, "$1 people");
  o = o.replace(/Stand: (\d{1,2})\. (\p{L}+) (\d{4})/gu, (_m, d, mo, y) => { const i = MONTHS_DE.indexOf(mo); return "As of " + (i >= 0 ? MONTHS_EN[i] : mo) + " " + Number(d) + ", " + y; });
  o = o.replace(/ab (\d+) €/g, "from €$1").replace(/ab (\d+) €/g, "from €$1");
  o = o.replace(/<span>pro Person und Nacht bei voller Belegung\. Beispiel: 4 Wochen ab (\d{1,2})\. (\p{L}+)<\/span>/gu, (_m, d, mo) => { const i = MONTHS_DE.indexOf(mo); return "<span>per person per night at full occupancy. Example: 4 weeks from " + (i >= 0 ? MONTHS_EN[i] : mo) + " " + Number(d) + "</span>"; });
  // Skript-Literale
  for (const [de, en] of [...S].sort((a, b) => b[0].length - a[0].length)) o = o.split("'" + de + "'").join("'" + en.replace(/'/g, "\\'") + "'");
  // HTML-Texte
  for (const [de, en] of [...H].sort((a, b) => b[0].length - a[0].length)) o = o.split(de).join(en);
  o = o.replace(/'de-DE'/g, "'en-GB'");
  return o;
}

// Kopf: Sprache, kanonische URL, hreflang
export function localizeHead(html: string, lang: Lang): string {
  const own = BASE + (lang === "en" ? EN_PATH : DE_PATH);
  let o = html.replace(/https:\/\/www\.green-man\.de\/firmenunterkuenfte-wolfsburg\/?/g, own);
  o = o.replace(/<html lang="de">/, '<html lang="' + lang + '">');
  const alt = '<link rel="alternate" hreflang="de" href="' + BASE + DE_PATH + '"><link rel="alternate" hreflang="en" href="' + BASE + EN_PATH + '"><link rel="alternate" hreflang="x-default" href="' + BASE + DE_PATH + '">';
  o = o.replace("</head>", alt + "</head>");
  if (lang === "en") o = o.replace(/og:locale" content="de_DE"/, 'og:locale" content="en_GB"').replace(/"inLanguage":"de-DE"/g, '"inLanguage":"en-GB"');
  return o;
}

// ---- API-Antworten (Suche, Fehler) ----
const A: Array<[string, string]> = [
  ["Beste Gesamtlösung", "Best overall"], ["Am nächsten zum Arbeitsort", "Closest to workplace"], ["Günstigster Preis", "Lowest price"],
  ["Jede Person erhält ein eigenes Schlafzimmer.", "Each person gets their own bedroom."],
  ["Für jede Person ist ein eigenes Bett vorhanden. Die Bettart (Einzel- oder Doppelbett) ist nicht überall hinterlegt, wir bestätigen sie bei der Anfrage.", "Each person has their own bed. The bed type (single or double) is not recorded everywhere; we confirm it with your enquiry."],
  ["Unterkünfte ohne Bettenangabe oder nur mit Doppelbetten wurden ausgelassen.", "Accommodation without bed information or with double beds only was left out."],
  ["Unterkünfte ohne hinterlegte Schlafzimmerzahl wurden für diese Anfrage nicht berücksichtigt.", "Accommodation without a recorded number of bedrooms was not considered for this search."],
  ["Die Schlafzimmerzahl ist bei einigen Unterkünften geschätzt.", "The number of bedrooms is estimated for some accommodation."],
  ["Es sind mehr Unterkünfte frei, als bepreist wurden. Die Auswahl kann unvollständig sein.", "More accommodation is available than was priced. The selection may be incomplete."],
  ["Im Zeitraum ist nichts Passendes frei.", "Nothing suitable is available for these dates."],
  ["Für diese Teamgröße und Ihre Anforderungen gibt es im Zeitraum keine passende Kombination. Bitte Zeitraum oder Anforderungen anpassen oder direkt anfragen.", "There is no suitable combination for this team size and your requirements in this period. Please adjust the dates or requirements, or ask us directly."],
  ["Bitte Einzug und Auszug angeben", "Please enter move-in and move-out dates"], ["Der Einzug darf nicht in der Vergangenheit liegen.", "The move-in date must not be in the past."],
  ["Der Auszug muss nach dem Einzug liegen.", "The move-out date must be after the move-in date."], ["Zeitraum zu lang (max. 365 Nächte)", "Period too long (max. 365 nights)"],
  ["Bitte Arbeitsort angeben", "Please enter a workplace"], ["Adresssuche nicht erreichbar", "Address search not available"],
  ["Arbeitsort nicht gefunden. Bitte Adresse oder Ort genauer angeben.", "Workplace not found. Please give a more precise address or place."],
  ["Der Arbeitsort liegt weit weg von Wolfsburg. Bitte Adresse prüfen.", "The workplace is far from Wolfsburg. Please check the address."],
  ["Elev8 nicht erreichbar", "Booking system not available"], ["Unterkunft nicht gefunden", "Accommodation not found"],
  ["Zu viele Anfragen. Bitte später erneut versuchen.", "Too many requests. Please try again later."], ["Zu viele Preisabfragen. Bitte später erneut versuchen.", "Too many price requests. Please try again later."],
  ["Zu viele Suchanfragen. Bitte später erneut versuchen.", "Too many searches. Please try again later."],
  ["Gerade sehr viele Suchanfragen. Bitte rufen Sie uns an: +49 5361 1811190", "Very many searches right now. Please call us: +49 5361 1811190"],
  ["Gerade viele Suchanfragen. Bitte in einer Minute erneut versuchen.", "Many searches right now. Please try again in a minute."],
  ["Bitte Firma, E-Mail, Zeitraum und Teamgröße angeben", "Please enter company, email, period and team size"],
  ["Die Anfrage kann gerade nicht gesendet werden. Bitte rufen Sie uns an unter +49 5361 1811190 oder schreiben Sie an info@green-man.de.", "Your enquiry cannot be sent right now. Please call us on +49 5361 1811190 or write to info@green-man.de."],
];

export function translateApiText(s: string): string {
  for (const [de, en] of A) if (s === de) return en;
  let m = s.match(/^Pro Schlafzimmer höchstens (\d+) Personen\.$/); if (m) return "At most " + m[1] + " people per bedroom.";
  m = s.match(/^Mehr Schlafzimmer als Personen sind nicht nötig\. Wir haben mit (\d+) Schlafzimmern gerechnet\.$/); if (m) return "More bedrooms than people are not needed. We calculated with " + m[1] + " bedrooms.";
  return s;
}

export function translateJson(v: any): any {
  if (typeof v === "string") return translateApiText(v);
  if (Array.isArray(v)) return v.map(translateJson);
  if (v && typeof v === "object") { const o: any = {}; for (const k of Object.keys(v)) o[k] = translateJson(v[k]); return o; }
  return v;
}
