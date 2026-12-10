window.QIA_CONFIG = Object.freeze({
  supabaseUrl: 'https://ptdghdduyuyswxgadfqa.supabase.co',
  supabaseAnonKey: 'eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.eyJpc3MiOiJzdXBhYmFzZSIsInJlZiI6InB0ZGdoZGR1eXV5c3d4Z2FkZnFhIiwicm9sZSI6ImFub24iLCJpYXQiOjE3OTMyOTY3NjYsImV4cCI6MjEwODg3Mjc2Nn0.o8mUgeFluoFIGTOEx37DvCmLYPLm2Er9d7g7lbP-UFo',
  tables: {
    comics: 'qia_quadrinhos',
    pages: 'qia_paginas',
    series: 'qia_series'
  },
  columns: {
    comic: {
      title: 'titulo',
      series: 'serie',
      seriesId: 'serie_id',
      episodeOrder: 'ordem_episodio',
      category: 'categoria',
      synopsis: 'sinopse',
      cover: 'capa_url'
    },
    series: {
      id: 'id',
      name: 'nome',
      category: 'categoria',
      synopsis: 'sinopse',
      cover: 'capa_url',
      status: 'status'
    },
    page: {
      comicId: 'quadrinho_id',
      number: 'numero',
      image: 'imagem_url',
      english: 'texto_original',
      portuguese: 'texto_traduzido'
    }
  }
});
