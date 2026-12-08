import React, { useMemo, useState } from 'react';
import { Check, Plus, X } from 'lucide-react';
import {
  addCustomCountry,
  addCustomMunicipality,
  addCustomProvince,
  getCountryOptions,
  getMunicipalityOptions,
  getProvinceOptions,
} from '../data/locations';

interface LocationCascadeSelectProps {
  country: string;
  province: string;
  municipality: string;
  onCountryChange: (value: string) => void;
  onProvinceChange: (value: string) => void;
  onMunicipalityChange: (value: string) => void;
  extraCountries?: string[];
  extraProvinces?: string[];
  extraMunicipalities?: string[];
  lockCountry?: boolean;
  requiredCountry?: boolean;
  requiredProvince?: boolean;
  compact?: boolean;
  labels?: {
    country?: string;
    province?: string;
    municipality?: string;
  };
}

const ADD_NEW_SENTINEL = '__ADD_NEW__';

export const LocationCascadeSelect: React.FC<LocationCascadeSelectProps> = ({
  country,
  province,
  municipality,
  onCountryChange,
  onProvinceChange,
  onMunicipalityChange,
  extraCountries = [],
  extraProvinces = [],
  extraMunicipalities = [],
  lockCountry = false,
  requiredCountry = false,
  requiredProvince = false,
  compact = false,
  labels,
}) => {
  const [refreshTick, setRefreshTick] = useState(0);
  const [addingField, setAddingField] = useState<'country' | 'province' | 'municipality' | null>(
    null
  );
  const [draftValue, setDraftValue] = useState('');

  const countryOptions = useMemo(
    () => getCountryOptions([...extraCountries, ...(country ? [country] : [])]),
    [extraCountries, country, refreshTick]
  );

  const provinceOptions = useMemo(
    () =>
      getProvinceOptions(country || 'Angola', [
        ...extraProvinces,
        ...(province ? [province] : []),
      ]),
    [country, extraProvinces, province, refreshTick]
  );

  const municipalityOptions = useMemo(
    () =>
      getMunicipalityOptions(country || 'Angola', province || '', [
        ...extraMunicipalities,
        ...(municipality ? [municipality] : []),
      ]),
    [country, province, extraMunicipalities, municipality, refreshTick]
  );

  const inputPad = compact ? 'px-2.5 py-1.5 text-xs' : 'px-3 py-2 text-sm';
  const labelText = compact ? 'text-[11px]' : 'text-xs';

  const handleSaveCustom = () => {
    const clean = draftValue.trim();
    if (!clean) return;
    if (addingField === 'country') {
      addCustomCountry(clean);
      onCountryChange(clean);
      onProvinceChange('');
      onMunicipalityChange('');
    } else if (addingField === 'province') {
      const targetCountry = country.trim() || 'Angola';
      addCustomProvince(targetCountry, clean);
      onProvinceChange(clean);
      onMunicipalityChange('');
    } else if (addingField === 'municipality') {
      const targetCountry = country.trim() || 'Angola';
      const targetProvince = province.trim() || 'Geral';
      addCustomMunicipality(targetCountry, targetProvince, clean);
      onMunicipalityChange(clean);
    }
    setDraftValue('');
    setAddingField(null);
    setRefreshTick((t) => t + 1);
  };

  return (
    <div className="grid grid-cols-1 sm:grid-cols-3 gap-2.5">
      {/* País */}
      <div>
        <label className={`block ${labelText} font-semibold text-slate-700 mb-1`}>
          {labels?.country || 'País'}
          {requiredCountry ? ' *' : ''}
        </label>
        {addingField === 'country' ? (
          <div className="flex items-center gap-1">
            <input
              type="text"
              value={draftValue}
              onChange={(e) => setDraftValue(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === 'Enter') {
                  e.preventDefault();
                  handleSaveCustom();
                }
              }}
              placeholder="Novo país..."
              maxLength={80}
              autoFocus
              className={`flex-1 min-w-0 border border-[#155EEF] rounded-lg bg-white ${inputPad}`}
            />
            <button
              type="button"
              onClick={handleSaveCustom}
              title="Guardar país"
              className="p-1.5 rounded-lg bg-[#155EEF] text-white hover:bg-[#0A2E6E] shrink-0"
            >
              <Check className="w-3.5 h-3.5" />
            </button>
            <button
              type="button"
              onClick={() => {
                setAddingField(null);
                setDraftValue('');
              }}
              title="Cancelar"
              className="p-1.5 rounded-lg border border-slate-300 text-slate-600 hover:bg-slate-100 shrink-0"
            >
              <X className="w-3.5 h-3.5" />
            </button>
          </div>
        ) : (
          <select
            value={country}
            disabled={lockCountry}
            required={requiredCountry}
            onChange={(e) => {
              const val = e.target.value;
              if (val === ADD_NEW_SENTINEL) {
                setDraftValue('');
                setAddingField('country');
                return;
              }
              onCountryChange(val);
              const nextProvs = getProvinceOptions(val);
              const nextProv = nextProvs[0] || '';
              onProvinceChange(nextProv);
              const nextMuns = nextProv ? getMunicipalityOptions(val, nextProv) : [];
              onMunicipalityChange(nextMuns[0] || '');
            }}
            className={`w-full border border-slate-300 rounded-lg bg-white disabled:bg-slate-100 ${inputPad}`}
          >
            <option value="">Selecionar país...</option>
            {countryOptions.map((c) => (
              <option key={c} value={c}>
                {c}
              </option>
            ))}
            {!lockCountry && (
              <option value={ADD_NEW_SENTINEL}>+ Adicionar outro país...</option>
            )}
          </select>
        )}
      </div>

      {/* Província / Região */}
      <div>
        <div className="flex items-center justify-between gap-1 mb-1">
          <label className={`block ${labelText} font-semibold text-slate-700`}>
            {labels?.province || 'Província / Cidade'}
            {requiredProvince ? ' *' : ''}
          </label>
          {addingField !== 'province' && (
            <button
              type="button"
              onClick={() => {
                setDraftValue('');
                setAddingField('province');
              }}
              className="inline-flex items-center gap-0.5 text-[10px] font-bold text-[#155EEF] hover:underline"
            >
              <Plus className="w-3 h-3" />
              <span>Outra</span>
            </button>
          )}
        </div>
        {addingField === 'province' ? (
          <div className="flex items-center gap-1">
            <input
              type="text"
              value={draftValue}
              onChange={(e) => setDraftValue(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === 'Enter') {
                  e.preventDefault();
                  handleSaveCustom();
                }
              }}
              placeholder="Nova província..."
              maxLength={100}
              autoFocus
              className={`flex-1 min-w-0 border border-[#155EEF] rounded-lg bg-white ${inputPad}`}
            />
            <button
              type="button"
              onClick={handleSaveCustom}
              title="Guardar província"
              className="p-1.5 rounded-lg bg-[#155EEF] text-white hover:bg-[#0A2E6E] shrink-0"
            >
              <Check className="w-3.5 h-3.5" />
            </button>
            <button
              type="button"
              onClick={() => {
                setAddingField(null);
                setDraftValue('');
              }}
              title="Cancelar"
              className="p-1.5 rounded-lg border border-slate-300 text-slate-600 hover:bg-slate-100 shrink-0"
            >
              <X className="w-3.5 h-3.5" />
            </button>
          </div>
        ) : (
          <select
            value={province}
            required={requiredProvince}
            onChange={(e) => {
              const val = e.target.value;
              if (val === ADD_NEW_SENTINEL) {
                setDraftValue('');
                setAddingField('province');
                return;
              }
              onProvinceChange(val);
              const nextMuns = val
                ? getMunicipalityOptions(country || 'Angola', val)
                : [];
              onMunicipalityChange(nextMuns[0] || '');
            }}
            className={`w-full border border-slate-300 rounded-lg bg-white ${inputPad}`}
          >
            <option value="">Selecionar província...</option>
            {provinceOptions.map((p) => (
              <option key={p} value={p}>
                {p}
              </option>
            ))}
            <option value={ADD_NEW_SENTINEL}>+ Adicionar outra província...</option>
          </select>
        )}
      </div>

      {/* Município / Localidade */}
      <div>
        <div className="flex items-center justify-between gap-1 mb-1">
          <label className={`block ${labelText} font-semibold text-slate-700`}>
            {labels?.municipality || 'Município'}
          </label>
          {addingField !== 'municipality' && (
            <button
              type="button"
              onClick={() => {
                setDraftValue('');
                setAddingField('municipality');
              }}
              className="inline-flex items-center gap-0.5 text-[10px] font-bold text-[#155EEF] hover:underline"
            >
              <Plus className="w-3 h-3" />
              <span>Outro</span>
            </button>
          )}
        </div>
        {addingField === 'municipality' ? (
          <div className="flex items-center gap-1">
            <input
              type="text"
              value={draftValue}
              onChange={(e) => setDraftValue(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === 'Enter') {
                  e.preventDefault();
                  handleSaveCustom();
                }
              }}
              placeholder="Novo município..."
              maxLength={100}
              autoFocus
              className={`flex-1 min-w-0 border border-[#155EEF] rounded-lg bg-white ${inputPad}`}
            />
            <button
              type="button"
              onClick={handleSaveCustom}
              title="Guardar município"
              className="p-1.5 rounded-lg bg-[#155EEF] text-white hover:bg-[#0A2E6E] shrink-0"
            >
              <Check className="w-3.5 h-3.5" />
            </button>
            <button
              type="button"
              onClick={() => {
                setAddingField(null);
                setDraftValue('');
              }}
              title="Cancelar"
              className="p-1.5 rounded-lg border border-slate-300 text-slate-600 hover:bg-slate-100 shrink-0"
            >
              <X className="w-3.5 h-3.5" />
            </button>
          </div>
        ) : (
          <select
            value={municipality}
            onChange={(e) => {
              const val = e.target.value;
              if (val === ADD_NEW_SENTINEL) {
                setDraftValue('');
                setAddingField('municipality');
                return;
              }
              onMunicipalityChange(val);
            }}
            className={`w-full border border-slate-300 rounded-lg bg-white ${inputPad}`}
          >
            <option value="">Selecionar município...</option>
            {municipalityOptions.map((m) => (
              <option key={m} value={m}>
                {m}
              </option>
            ))}
            <option value={ADD_NEW_SENTINEL}>+ Adicionar outro município...</option>
          </select>
        )}
      </div>
    </div>
  );
};
