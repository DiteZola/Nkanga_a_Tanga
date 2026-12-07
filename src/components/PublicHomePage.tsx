import React, { useState } from 'react';
import {
  Calendar,
  Heart,
  Image as ImageIcon,
  LogIn,
  MapPin,
  MessageCircle,
  UserPlus,
  X,
} from 'lucide-react';
import { defaultEmblemImg, defaultHeroImg } from '../lib/defaultAssets';
import { FamilyImage } from './FamilyImage';
import { PWAInstallButton } from './PWAInstallButton';
import {
  FamilySettings,
  PublicEvent,
  PublicHighlight,
} from '../types/family';

interface PublicHomePageProps {
  settings: FamilySettings;
  highlights: PublicHighlight[];
  events: PublicEvent[];
  onOpenAuth: (mode: 'login' | 'register') => void;
}

export const PublicHomePage: React.FC<PublicHomePageProps> = ({
  settings,
  highlights,
  events,
  onOpenAuth,
}) => {
  const [lightboxImages, setLightboxImages] = useState<string[] | null>(null);
  const [lightboxIdx, setLightboxIdx] = useState(0);

  return (
    <div className="min-h-screen bg-[#F2F6FC] text-slate-900 flex flex-col">
      {/* Top Navigation Bar */}
      <header className="sticky top-0 z-30 bg-white/95 backdrop-blur border-b border-[#DCE6F5]">
        <div className="max-w-7xl mx-auto px-4 sm:px-8 py-3.5 flex items-center justify-between gap-6">
          <a
            href="#inicio"
            className="flex items-center gap-3 whitespace-nowrap shrink-0"
          >
            <div className="w-10 h-10 rounded-full border-2 border-[#F4B400] bg-white p-0.5 overflow-hidden shrink-0">
              <FamilyImage
                src={settings.logoImageUrl || defaultEmblemImg}
                fallbackSrc={defaultEmblemImg}
                alt={`Emblema Família ${settings.familyName}`}
                className="w-full h-full object-contain rounded-full"
              />
            </div>
            <span className="font-display font-extrabold text-base sm:text-lg text-[#0A2E6E] tracking-tight truncate max-w-[160px] sm:max-w-none">
              Família {settings.familyName}
            </span>
          </a>

          <nav className="hidden md:flex items-center gap-6 text-sm font-semibold text-slate-600">
            <a href="#inicio" className="hover:text-[#155EEF] transition-colors whitespace-nowrap">
              Início
            </a>
            <a href="#imagens" className="hover:text-[#155EEF] transition-colors whitespace-nowrap">
              Principais Imagens
            </a>
            <a href="#eventos" className="hover:text-[#155EEF] transition-colors whitespace-nowrap">
              Eventos
            </a>
          </nav>

          <div className="flex items-center gap-2 shrink-0">
            <div className="hidden sm:block">
              <PWAInstallButton variant="header" />
            </div>
            <button
              type="button"
              onClick={() => onOpenAuth('login')}
              className="inline-flex items-center gap-1.5 px-3 sm:px-4 py-2 rounded-lg border border-[#155EEF] text-[#0A2E6E] text-xs sm:text-sm font-bold hover:bg-blue-50 transition-colors whitespace-nowrap"
            >
              <LogIn className="w-4 h-4" />
              <span>Entrar</span>
            </button>
            <button
              type="button"
              onClick={() => onOpenAuth('register')}
              className="inline-flex items-center gap-1.5 px-3 sm:px-4 py-2 rounded-lg bg-[#155EEF] text-white text-xs sm:text-sm font-bold hover:bg-[#0A2E6E] transition-colors whitespace-nowrap"
            >
              <UserPlus className="w-4 h-4 text-[#F4B400]" />
              <span>Cadastrar-se</span>
            </button>
          </div>
        </div>
      </header>

      <main className="flex-1">
        {/* Hero Section */}
        <section
          id="inicio"
          className="relative overflow-hidden bg-gradient-to-br from-[#DCEEFF] via-[#F2F8FF] to-white border-b border-[#DCE6F5]"
        >
          <div className="max-w-7xl mx-auto px-4 sm:px-8 py-12 lg:py-16 grid grid-cols-1 lg:grid-cols-12 gap-8 items-center">
            <div className="lg:col-span-6 space-y-6">
              <div className="flex items-center gap-4">
                <div className="w-20 h-20 rounded-full bg-white border-2 border-[#F4B400] shadow-sm p-1 shrink-0 overflow-hidden">
                  <FamilyImage
                    src={settings.logoImageUrl || defaultEmblemImg}
                    fallbackSrc={defaultEmblemImg}
                    alt={`Brasão Família ${settings.familyName}`}
                    className="w-full h-full object-contain rounded-full"
                  />
                </div>
                <div>
                  <p className="text-xs font-bold tracking-wide text-[#155EEF]">
                    Aldeia {settings.village} · {settings.region} · {settings.country}
                  </p>
                  <h1 className="text-3xl sm:text-5xl font-extrabold text-[#0A2E6E] tracking-tight leading-tight text-balance">
                    Família {settings.familyName}
                  </h1>
                </div>
              </div>

              <p className="text-lg sm:text-xl italic font-medium text-[#0A2E6E]/90 leading-relaxed max-w-xl">
                “{settings.motto}”
              </p>

              <p className="text-sm sm:text-base text-slate-600 leading-relaxed max-w-xl">
                {settings.mission}
              </p>

              <div className="grid grid-cols-2 sm:grid-cols-4 gap-3 pt-1 max-w-xl">
                <div className="bg-white/85 border border-[#DCE6F5] rounded-xl px-3.5 py-2.5">
                  <p className="text-[11px] text-slate-500">Família</p>
                  <p className="text-xs font-bold text-[#0A2E6E] mt-0.5 truncate">{settings.familyName}</p>
                </div>
                <div className="bg-white/85 border border-[#DCE6F5] rounded-xl px-3.5 py-2.5">
                  <p className="text-[11px] text-slate-500">Aldeia</p>
                  <p className="text-xs font-bold text-[#0A2E6E] mt-0.5 truncate">{settings.village}</p>
                </div>
                <div className="bg-white/85 border border-[#DCE6F5] rounded-xl px-3.5 py-2.5">
                  <p className="text-[11px] text-slate-500">Região</p>
                  <p className="text-xs font-bold text-[#0A2E6E] mt-0.5 truncate">{settings.region}</p>
                </div>
                <div className="bg-white/85 border border-[#DCE6F5] rounded-xl px-3.5 py-2.5">
                  <p className="text-[11px] text-slate-500">País</p>
                  <p className="text-xs font-bold text-[#0A2E6E] mt-0.5 truncate">{settings.country}</p>
                </div>
              </div>
            </div>

            <div className="lg:col-span-6">
              <div className="relative rounded-2xl overflow-hidden border-2 border-[#F4B400]/60 shadow-sm bg-white">
                <FamilyImage
                  src={settings.heroImageUrl || defaultHeroImg}
                  fallbackSrc={defaultHeroImg}
                  alt={`Família ${settings.familyName} — Aldeia ${settings.village}, ${settings.region}, ${settings.country}`}
                  className="w-full h-[320px] sm:h-[380px] object-cover"
                />
                <div className="absolute inset-x-0 bottom-0 h-2 bg-gradient-to-r from-[#0A2E6E] via-[#F4B400] to-[#155EEF]" />
              </div>
            </div>
          </div>
        </section>

        {/* Real Approved Highlights (Zero fictitious images or counts) */}
        <section id="imagens" className="max-w-7xl mx-auto px-4 sm:px-8 py-6">
          <div className="flex flex-col sm:flex-row sm:items-end justify-between gap-2 mb-6">
            <div>
              <h2 className="text-2xl font-bold text-[#0A2E6E]">
                Principais Imagens e Registos Aprovados
              </h2>
              <p className="text-sm text-slate-600 mt-1">
                Fotografias reais partilhadas pelos membros e aprovadas pelo Administrador e pelos Mais Velhos da Família.
              </p>
            </div>
          </div>

          {highlights.length === 0 ? (
            <div className="bg-white border border-[#DCE6F5] rounded-2xl p-8 text-center space-y-2">
              <ImageIcon className="w-10 h-10 text-slate-300 mx-auto" />
              <h3 className="text-sm font-bold text-[#0A2E6E]">
                Nenhuma fotografia publicada na página inicial ainda
              </h3>
              <p className="text-xs text-slate-500 max-w-lg mx-auto leading-relaxed">
                As imagens aqui exibidas provêm exclusivamente de publicações reais cadastradas na rede social interna e aprovadas pelo Administrador ou pelos Mais Velhos.
              </p>
            </div>
          ) : (
            <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-6">
              {highlights.map((item) => {
                const gallery =
                  item.imageUrls && item.imageUrls.length > 0
                    ? item.imageUrls
                    : [item.imageUrl];
                const extraCount = gallery.length - 1;

                return (
                  <article
                    key={item.id}
                    className="bg-white border border-[#DCE6F5] rounded-2xl overflow-hidden flex flex-col justify-between"
                  >
                    <div>
                      <button
                        type="button"
                        onClick={() => {
                          setLightboxImages(gallery);
                          setLightboxIdx(0);
                        }}
                        className="relative block w-full aspect-[16/10] bg-slate-100 overflow-hidden group text-left"
                      >
                        <FamilyImage
                          src={gallery[0]}
                          alt={item.title}
                          referrerPolicy="no-referrer"
                          className="w-full h-full object-cover group-hover:scale-[1.02] transition-transform"
                        />
                        {extraCount > 0 && (
                          <span className="absolute bottom-2.5 right-2.5 px-2.5 py-1 rounded-md bg-[#0A2E6E]/85 text-white text-xs font-bold tabular-nums">
                            +{extraCount} {extraCount === 1 ? 'foto' : 'fotos'}
                          </span>
                        )}
                      </button>

                      <div className="p-5 space-y-2">
                        <h3 className="font-bold text-[#0A2E6E] text-base">
                          {item.title}
                        </h3>
                        <p className="text-sm text-slate-600 leading-relaxed">
                          {item.caption}
                        </p>
                        {item.featuredComment && (
                          <div className="pt-2 border-t border-slate-100 text-xs text-slate-600 italic">
                            “{item.featuredComment}”
                          </div>
                        )}
                      </div>
                    </div>

                    <div className="px-5 py-3 bg-[#F2F6FC] border-t border-[#DCE6F5] flex items-center justify-between text-xs text-slate-600">
                      <div className="flex items-center gap-4 tabular-nums">
                        <span className="inline-flex items-center gap-1 font-semibold text-[#0A2E6E]">
                          <Heart className="w-3.5 h-3.5 text-[#F4B400]" />
                          {item.reactionsCount} reações
                        </span>
                        <span className="inline-flex items-center gap-1 font-semibold text-slate-700">
                          <MessageCircle className="w-3.5 h-3.5 text-[#155EEF]" />
                          {item.commentsCount} comentários
                        </span>
                      </div>
                      <span className="text-slate-500">Por {item.authorName}</span>
                    </div>
                  </article>
                );
              })}
            </div>
          )}
        </section>

        {/* Real Public Events Section */}
        <section id="eventos" className="max-w-7xl mx-auto px-4 sm:px-8 py-10">
          <div className="mb-6">
            <h2 className="text-2xl font-bold text-[#0A2E6E]">
              Eventos Cadastrados da Família
            </h2>
            <p className="text-sm text-slate-600 mt-1">
              Eventos reais criados pelos membros e aprovados pela administração para a página inicial.
            </p>
          </div>

          {events.length === 0 ? (
            <div className="bg-white border border-[#DCE6F5] rounded-2xl p-6">
              <div className="space-y-1">
                <div className="flex items-center gap-2 text-xs text-slate-500 font-semibold">
                  <Calendar className="w-4 h-4 text-[#155EEF]" />
                  <span>Nenhum evento público cadastrado até ao momento</span>
                </div>
                <p className="text-sm text-slate-600">
                  Assim que eventos forem criados na plataforma e aprovados para divulgação pública, aparecerão automaticamente aqui.
                </p>
              </div>
            </div>
          ) : (
            <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
              {events.map((ev) => (
                <div
                  key={ev.id}
                  className="bg-white border border-[#DCE6F5] rounded-xl p-5 space-y-2"
                >
                  <div className="flex flex-wrap items-center gap-2 text-xs text-slate-500">
                    <span className="font-semibold text-[#155EEF]">{ev.eventType}</span>
                    {ev.eventStatus === 'planned' && (
                      <>
                        <span aria-hidden="true">·</span>
                        <span className="px-2 py-0.5 rounded bg-emerald-50 border border-emerald-200 font-bold text-emerald-700">
                          Evento Planeado
                        </span>
                      </>
                    )}
                    <span aria-hidden="true">·</span>
                    <span className="font-mono tabular-nums">
                      {ev.date}
                      {ev.plannedTime ? ` · ${ev.plannedTime}` : ''}
                    </span>
                    <span aria-hidden="true">·</span>
                    <span className="inline-flex items-center gap-1">
                      <MapPin className="w-3 h-3" />
                      {ev.location}
                    </span>
                  </div>
                  <h3 className="font-bold text-[#0A2E6E]">{ev.title}</h3>
                  <p className="text-sm text-slate-600 leading-relaxed">{ev.summary}</p>
                </div>
              ))}
            </div>
          )}
        </section>
      </main>

      <footer className="bg-[#0A2E6E] text-blue-100 py-6 border-t-4 border-[#F4B400]">
        <div className="max-w-7xl mx-auto px-4 sm:px-8 flex flex-col sm:flex-row items-center justify-between gap-3 text-xs">
          <p>
            Família {settings.familyName} · Aldeia {settings.village} · {settings.region},{' '}
            {settings.country}
          </p>
          <p className="text-amber-300 font-medium">{settings.motto}</p>
        </div>
      </footer>

      {/* Multi-photo Lightbox */}
      {lightboxImages && lightboxImages.length > 0 && (
        <div className="fixed inset-0 z-50 bg-slate-950/90 flex items-center justify-center p-4">
          <button
            type="button"
            onClick={() => setLightboxImages(null)}
            aria-label="Fechar galeria"
            className="absolute top-4 right-4 p-2 rounded-full bg-white/15 text-white hover:bg-white/25"
          >
            <X className="w-5 h-5" />
          </button>

          <div className="max-w-4xl w-full space-y-3">
            <FamilyImage
              src={lightboxImages[lightboxIdx]}
              alt="Fotografia ampliada"
              referrerPolicy="no-referrer"
              className="w-full max-h-[75vh] object-contain rounded-xl bg-black/40"
            />
            {lightboxImages.length > 1 && (
              <div className="flex items-center justify-center gap-2 overflow-x-auto py-1">
                {lightboxImages.map((url, idx) => (
                  <button
                    key={url + idx}
                    type="button"
                    onClick={() => setLightboxIdx(idx)}
                    className={`w-16 h-12 rounded-lg overflow-hidden border-2 shrink-0 ${
                      idx === lightboxIdx ? 'border-[#F4B400]' : 'border-transparent opacity-60'
                    }`}
                  >
                    <FamilyImage
                      src={url}
                      alt={`Miniatura ${idx + 1}`}
                      referrerPolicy="no-referrer"
                      className="w-full h-full object-cover"
                    />
                  </button>
                ))}
              </div>
            )}
          </div>
        </div>
      )}
    </div>
  );
};
