const CUSTOM_LOCATIONS_KEY = 'nkanga_custom_locations_v1';

export interface CustomLocationsStore {
  countries: string[];
  provincesByCountry: Record<string, string[]>;
  municipalitiesByProvince: Record<string, string[]>;
}

const BASE_LOCATIONS: Record<string, Record<string, string[]>> = {
  Angola: {
    Zaire: ['Mbanza Kongo', 'Soyo', 'Nzeto', 'Tomboco', 'Kuimba', 'Nóqui'],
    Luanda: [
      'Luanda',
      'Belas',
      'Cacuaco',
      'Cazenga',
      'Ícolo e Bengo',
      'Kilamba Kiaxi',
      'Quiçama',
      'Talatona',
      'Viana',
    ],
    Bengo: ['Caxito (Dande)', 'Ambriz', 'Bula Atumba', 'Dembos', 'Nambuangongo', 'Pango Aluquém'],
    Benguela: [
      'Benguela',
      'Lobito',
      'Baía Farta',
      'Balombo',
      'Bocoio',
      'Caimbambo',
      'Catumbela',
      'Chongorói',
      'Cubal',
      'Ganda',
    ],
    Bié: ['Cuito', 'Andulo', 'Camacupa', 'Catabola', 'Chinguar', 'Chitembo', 'Cuemba', 'Cunhinga', 'Nharea'],
    Cabinda: ['Cabinda', 'Belize', 'Buco-Zau', 'Cacongo'],
    'Cuando Cubango': ['Menongue', 'Calai', 'Cuangar', 'Cuchi', 'Cuito Cuanavale', 'Dirico', 'Mavinga', 'Nancova', 'Rivungo'],
    'Cuanza Norte': ['Ndalatando (Cazengo)', 'Ambaca', 'Banga', 'Bolongongo', 'Cambambe', 'Golungo Alto', 'Lucala', 'Quiculungo', 'Samba Cajú'],
    'Cuanza Sul': ['Sumbe', 'Amboim', 'Cassongue', 'Cela', 'Conda', 'Ebo', 'Libolo', 'Mussende', 'Porto Amboim', 'Quibala', 'Quilenda', 'Seles'],
    Cunene: ['Ondjiva (Cuanhama)', 'Cahama', 'Curoca', 'Cuvelai', 'Namacunde', 'Ombadja'],
    Huambo: ['Huambo', 'Bailundo', 'Caála', 'Catchiungo', 'Chicala-Choloanga', 'Chinjenje', 'Ecunha', 'Londuimbali', 'Longonjo', 'Mungo', 'Ucuma'],
    Huíla: ['Lubango', 'Caconda', 'Caluquembe', 'Chiange', 'Chibia', 'Chicomba', 'Chipindo', 'Cuvango', 'Humpata', 'Jamba', 'Matala', 'Quilengues', 'Quipungo'],
    'Lunda Norte': ['Dundo (Chitato)', 'Cambulo', 'Capenda-Camulemba', 'Caungula', 'Cuango', 'Cuílo', 'Lubalo', 'Lucapa', 'Xá-Muteba'],
    'Lunda Sul': ['Saurimo', 'Cacolo', 'Dala', 'Muconda'],
    Malanje: ['Malanje', 'Cacuso', 'Calandula', 'Cambundi-Catembo', 'Cangandala', 'Caombo', 'Cuaba Nzogo', 'Cunda-Dia-Baze', 'Luquembo', 'Marimba', 'Massango', 'Mucari', 'Quela', 'Quirima'],
    Moxico: ['Luena (Moxico)', 'Alto Zambeze', 'Bundas', 'Camanongue', 'Cameia', 'Léua', 'Luacano', 'Luau', 'Luchazes'],
    Namibe: ['Moçâmedes', 'Bibala', 'Camucuio', 'Tômbwa', 'Virei'],
    Uíge: [
      'Uíge',
      'Alto Cauale',
      'Ambuíla',
      'Bembe',
      'Buengas',
      'Bungo',
      'Damba',
      'Maquela do Zombo',
      'Milunga',
      'Mucaba',
      'Negage',
      'Puri',
      'Quimbele',
      'Quitexe',
      'Sanza Pombo',
      'Songo',
    ],
  },
  Portugal: {
    Lisboa: ['Lisboa', 'Amadora', 'Cascais', 'Loures', 'Odivelas', 'Oeiras', 'Sintra', 'Vila Franca de Xira'],
    Porto: ['Porto', 'Gaia', 'Matosinhos', 'Maia', 'Gondomar', 'Valongo'],
    Setúbal: ['Setúbal', 'Almada', 'Barreiro', 'Seixal', 'Montijo'],
    Braga: ['Braga', 'Guimarães', 'Barcelos', 'Famalicão'],
    Coimbra: ['Coimbra', 'Figueira da Foz'],
  },
  França: {
    'Île-de-France': ['Paris', 'Saint-Denis', 'Créteil', 'Nanterre', 'Versailles', 'Évry'],
    'Auvergne-Rhône-Alpes': ['Lyon', 'Grenoble', 'Saint-Étienne'],
    Occitanie: ['Toulouse', 'Montpellier'],
    'Nouvelle-Aquitaine': ['Bordeaux'],
  },
  Bélgica: {
    Bruxelas: ['Bruxelas', 'Ixelles', 'Schaerbeek', 'Anderlecht'],
    Flandres: ['Antuérpia', 'Gante', 'Lovaina'],
    Valónia: ['Liège', 'Charleroi', 'Namur'],
  },
  'Reino Unido': {
    Inglaterra: ['Londres', 'Manchester', 'Birmingham', 'Leeds', 'Liverpool'],
    Escócia: ['Edimburgo', 'Glasgow'],
  },
  Brasil: {
    'São Paulo': ['São Paulo', 'Campinas', 'Santos'],
    'Rio de Janeiro': ['Rio de Janeiro', 'Niterói'],
    'Minas Gerais': ['Belo Horizonte'],
    Bahia: ['Salvador'],
  },
  'Estados Unidos': {
    'Nova Iorque': ['Nova Iorque', 'Buffalo'],
    Texas: ['Houston', 'Dallas', 'Austin'],
    Califórnia: ['Los Angeles', 'San Francisco'],
    Massachusetts: ['Boston'],
  },
  'África do Sul': {
    Gauteng: ['Joanesburgo', 'Pretória'],
    'Cabo Ocidental': ['Cidade do Cabo'],
  },
  'República Democrática do Congo': {
    Kinshasa: ['Kinshasa'],
    'Kongo Central': ['Matadi', 'Mbanza-Ngungu', 'Boma', 'Songololo'],
  },
  'República do Congo': {
    Brazzaville: ['Brazzaville'],
    'Pointe-Noire': ['Pointe-Noire'],
  },
  Namíbia: {
    Khomas: ['Windhoek'],
    Oshana: ['Oshakati'],
    Erongo: ['Walvis Bay', 'Swakopmund'],
  },
  Alemanha: {
    Berlim: ['Berlim'],
    Baviera: ['Munique', 'Nuremberga'],
    'Renânia do Norte': ['Colónia', 'Düsseldorf'],
  },
  Espanha: {
    Madrid: ['Madrid'],
    Catalunha: ['Barcelona'],
  },
  Suíça: {
    Genebra: ['Genebra'],
    Zurique: ['Zurique'],
    Vaud: ['Lausana'],
  },
  Canadá: {
    Ontário: ['Toronto', 'Ottawa'],
    Quebec: ['Montreal'],
  },
};

function normalizeKey(value: string): string {
  return value.trim().toLowerCase();
}

export function readCustomLocations(): CustomLocationsStore {
  try {
    const raw = localStorage.getItem(CUSTOM_LOCATIONS_KEY);
    if (!raw) {
      return { countries: [], provincesByCountry: {}, municipalitiesByProvince: {} };
    }
    const parsed = JSON.parse(raw) as Partial<CustomLocationsStore>;
    return {
      countries: Array.isArray(parsed.countries) ? parsed.countries : [],
      provincesByCountry: parsed.provincesByCountry || {},
      municipalitiesByProvince: parsed.municipalitiesByProvince || {},
    };
  } catch {
    return { countries: [], provincesByCountry: {}, municipalitiesByProvince: {} };
  }
}

function saveCustomLocations(store: CustomLocationsStore): void {
  try {
    localStorage.setItem(CUSTOM_LOCATIONS_KEY, JSON.stringify(store));
  } catch {
    // Ignore storage quota errors
  }
}

export function addCustomCountry(country: string): void {
  const clean = country.trim();
  if (!clean) return;
  const store = readCustomLocations();
  if (!store.countries.some((c) => normalizeKey(c) === normalizeKey(clean))) {
    store.countries.push(clean);
    saveCustomLocations(store);
  }
}

export function addCustomProvince(country: string, province: string): void {
  const cleanCountry = country.trim() || 'Angola';
  const cleanProvince = province.trim();
  if (!cleanProvince) return;
  addCustomCountry(cleanCountry);
  const store = readCustomLocations();
  const cKey = normalizeKey(cleanCountry);
  const list = store.provincesByCountry[cKey] || [];
  if (!list.some((p) => normalizeKey(p) === normalizeKey(cleanProvince))) {
    store.provincesByCountry[cKey] = [...list, cleanProvince];
    saveCustomLocations(store);
  }
}

export function addCustomMunicipality(
  country: string,
  province: string,
  municipality: string
): void {
  const cleanCountry = country.trim() || 'Angola';
  const cleanProvince = province.trim();
  const cleanMun = municipality.trim();
  if (!cleanMun) return;
  if (cleanProvince) addCustomProvince(cleanCountry, cleanProvince);
  const store = readCustomLocations();
  const mKey = `${normalizeKey(cleanCountry)}|${normalizeKey(cleanProvince)}`;
  const list = store.municipalitiesByProvince[mKey] || [];
  if (!list.some((m) => normalizeKey(m) === normalizeKey(cleanMun))) {
    store.municipalitiesByProvince[mKey] = [...list, cleanMun];
    saveCustomLocations(store);
  }
}

function mergeUniqueCaseInsensitive(items: string[]): string[] {
  const map = new Map<string, string>();
  for (const item of items) {
    const clean = item.trim();
    if (!clean) continue;
    const key = normalizeKey(clean);
    if (!map.has(key)) map.set(key, clean);
  }
  return Array.from(map.values());
}

export function getCountryOptions(extra: string[] = []): string[] {
  const store = readCustomLocations();
  return mergeUniqueCaseInsensitive([
    'Angola',
    ...Object.keys(BASE_LOCATIONS),
    ...store.countries,
    ...extra,
  ]);
}

export function getProvinceOptions(country: string, extra: string[] = []): string[] {
  const cleanCountry = country.trim() || 'Angola';
  const cKey = normalizeKey(cleanCountry);
  const store = readCustomLocations();

  const baseCountryEntry = Object.entries(BASE_LOCATIONS).find(
    ([name]) => normalizeKey(name) === cKey
  );
  const baseProvinces = baseCountryEntry ? Object.keys(baseCountryEntry[1]) : [];
  const customProvinces = store.provincesByCountry[cKey] || [];

  return mergeUniqueCaseInsensitive([...baseProvinces, ...customProvinces, ...extra]);
}

export function getMunicipalityOptions(
  country: string,
  province: string,
  extra: string[] = []
): string[] {
  const cleanCountry = country.trim() || 'Angola';
  const cleanProvince = province.trim();
  const cKey = normalizeKey(cleanCountry);
  const pKey = normalizeKey(cleanProvince);
  const store = readCustomLocations();

  const baseCountryEntry = Object.entries(BASE_LOCATIONS).find(
    ([name]) => normalizeKey(name) === cKey
  );
  let baseMunicipalities: string[] = [];
  if (baseCountryEntry && pKey) {
    const provEntry = Object.entries(baseCountryEntry[1]).find(
      ([provName]) => normalizeKey(provName) === pKey
    );
    if (provEntry) {
      baseMunicipalities = provEntry[1];
    }
  }

  const customMunicipalities = store.municipalitiesByProvince[`${cKey}|${pKey}`] || [];
  return mergeUniqueCaseInsensitive([
    ...baseMunicipalities,
    ...customMunicipalities,
    ...extra,
  ]);
}
