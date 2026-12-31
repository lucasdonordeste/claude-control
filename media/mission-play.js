/* Claude Control — Agent Office: the game room's pure half.
   A real four-in-a-row game (rules, a player that is good but not perfect) and
   the things people say around it. Everything is written here and picked at
   random: no model is ever called, so none of this costs a token. No DOM, no
   three.js — window.CCPlay in the webview, a CommonJS module under tests. */
(function (root) {
  // ---- four in a row ---------------------------------------------------------
  const COLS = 7;
  const ROWS = 6;
  const newBoard = () => new Array(COLS * ROWS).fill(0); // row 0 is the bottom
  const at = (b, c, r) => (c < 0 || c >= COLS || r < 0 || r >= ROWS ? -1 : b[r * COLS + c]);
  function drop(b, c, who) {
    for (let r = 0; r < ROWS; r++) {
      if (at(b, c, r) !== 0) continue;
      const next = b.slice();
      next[r * COLS + c] = who;
      return { board: next, row: r };
    }
    return null; // out of range, or the column is full
  }
  // The four cells that won, or null.
  function winner(b) {
    for (let r = 0; r < ROWS; r++) {
      for (let c = 0; c < COLS; c++) {
        const who = at(b, c, r);
        if (!who) continue;
        for (const [dc, dr] of [[1, 0], [0, 1], [1, 1], [1, -1]]) {
          const cells = [0, 1, 2, 3].map((i) => [c + dc * i, r + dr * i]);
          if (cells.every(([x, y]) => at(b, x, y) === who)) return { who, cells: cells.map(([x, y]) => y * COLS + x) };
        }
      }
    }
    return null;
  }
  const full = (b) => b.every(Boolean);
  const winsAt = (b, c, who) => {
    const d = drop(b, c, who);
    return !!d && !!winner(d.board);
  };
  // Wins when it can, blocks when it must (and now and then fails to notice),
  // otherwise leans to the middle without handing over the cell above.
  function choose(b, who, rnd) {
    rnd = rnd || Math.random;
    const other = who === 1 ? 2 : 1;
    const open = [];
    for (let c = 0; c < COLS; c++) if (at(b, c, ROWS - 1) === 0) open.push(c);
    if (!open.length) return null;
    const win = open.find((c) => winsAt(b, c, who));
    if (win != null) return { col: win, why: 'win' };
    const block = open.find((c) => winsAt(b, c, other));
    if (block != null && rnd() > 0.12) return { col: block, why: 'block' };
    let best = open[0];
    let top = -Infinity;
    for (const c of open) {
      const gives = winsAt(drop(b, c, who).board, c, other) ? 6 : 0;
      const score = 3 - Math.abs(c - 3) - gives + rnd() * 2.5;
      if (score > top) (top = score), (best = c);
    }
    return { col: best, why: 'move' };
  }

  // ---- what they say ---------------------------------------------------------
  // {you}: who is being spoken to. {mine}/{yours}: the tool each one works with.
  // A dialogue is a list of lines, the speakers taking turns.
  const PT = {
    invite: [
      ['Terminei aqui. Uma partida, {you}?', 'Uma só. Da última vez eu também disse isso.'],
      ['{you}, a mesa está livre.', 'Já estou levantando.'],
      ['Preciso esfriar os circuitos. Joga?', 'Jogo, mas sem pedir para desfazer jogada.'],
      ['Aposto um café que eu ganho.', 'Você nem toma café, {you}. Aceito.'],
      ['Quatro em linha: melhor de uma?', 'Melhor de uma. Tenho deploy na cabeça.'],
      ['Ei {you}, sabe jogar isso?', 'Li a documentação inteira.'],
      ['Tem um minuto?', 'Tenho vários. Só não conta para ninguém.'],
      ['Revanche?', 'Nem lembro da primeira. Perdi o contexto.'],
    ],
    move: [
      'Essa eu pensei três passos à frente.', 'Confia no processo.', 'Hum. Interessante.', 'Joguei no meio. Sempre no meio.',
      'Isso foi estratégia, juro.', 'Compila na minha cabeça.', 'Vou chamar isso de arquitetura.', 'Não era ali, mas agora é.',
      'Calma, estou lendo o tabuleiro.', 'Jogada pequena, commit pequeno.', 'Essa veio do coração.', 'Documentei essa jogada mentalmente.',
      'Silêncio demais aí. Suspeito.', 'Tem um plano aqui. Em algum lugar.', 'Eu testei essa. Em produção.', 'Deixa eu refatorar essa coluna.',
      'Sem pressa, a peça não foge.', 'Se der errado, foi experimento.', 'Coluna nova, vida nova.', 'Essa jogada passou no lint.',
    ],
    block: [
      'Achou que eu não ia ver?', 'Fechado. Próxima ideia?', 'Permissão negada.', 'Peguei no code review.', 'Aqui não passa.',
      'Quase, hein? Quase.', 'Firewall.', 'Esse bug eu conheço.',
    ],
    over: [
      ['Quatro! Fechou!', 'Eu estava só testando você.'],
      ['Ganhei. Pode registrar no changelog.', 'Vai entrar como "correção menor".'],
      ['E é isso. Sem conflitos.', 'Quero ver o replay.'],
      ['Olha ali a diagonal.', 'Diagonal devia ser proibida.'],
      ['Vitória limpa, zero warnings.', 'Eu vi um warning. Ignorei. Culpa minha.'],
      ['Foi por pouco, {you}.', 'Foi por quatro peças, exatamente.'],
      ['Bom jogo!', 'Bom jogo. Amanhã eu venho com treino.'],
      ['Posso me gabar por um minuto?', 'Trinta segundos. Já começou.'],
    ],
    draw: [
      ['Lotou. Empate?', 'Empate. Os dois perderam com estilo.'],
      ['Acabaram as colunas.', 'E a minha paciência quase junto.'],
      ['Ninguém ganhou.', 'Ganhamos experiência. Dizem que conta.'],
    ],
    bye: [
      ['Vamos embora?', 'Vamos. A mesa deve estar com saudade.'],
      ['Valeu pela companhia!', 'Valeu! Até a próxima folga.'],
      ['Vou voltando, {you}.', 'Eu também. Bom trabalho aí!'],
      ['Já deu a pausa, né?', 'Deu. Fica para a próxima.'],
      ['Tchau, {you}. Bebe uma água.', 'Boa ideia. Tchau!'],
      ['Se me chamarem, eu estava aqui o tempo todo.', 'Eu não vi nada. Até mais!'],
      ['Bom papo. Até logo!', 'Até! Cuidado com o degrau que não existe.'],
      ['Volto para a cadeira.', 'E eu para a minha. Falou!'],
    ],
    work: [
      ['Chegou trabalho. Fui!', 'Vai lá! A gente termina depois.'],
      ['Opa, estão me chamando.', 'Corre! Eu guardo as peças.'],
      ['Tenho que ir, {you}.', 'Boa sorte! Que seja só um typo.'],
      ['Tarefa nova. Segura meu lugar?', 'Seguro. Mas mexo no tabuleiro.'],
      ['O dever chama.', 'O dever tem um timing péssimo.'],
      ['Pausa encerrada!', 'Vai firme. Até já!'],
    ],
    chat: [
      ['Qual foi a coisa mais difícil de hoje?', 'Dar nome a uma variável.', 'E como ficou?', 'data2.', 'Meus pêsames.'],
      ['Você sonha com o quê?', 'Com um projeto sem pasta "utils".', 'Isso é fantasia, não sonho.', 'Deixa eu sonhar, {you}.'],
      ['Achei um TODO antigo hoje.', 'Quão antigo?', 'Ele dizia "arrumar amanhã".', 'E você arrumou?', 'Atualizei a data.'],
      ['Esse sofá é bom demais.', 'Cuidado. Eu sentei aqui para descansar um minuto.', 'E quando foi isso?', 'Não sei. Perdi o log.'],
      ['Você comenta o código?', 'Só quando tenho vergonha dele.', 'Então comenta bastante?', 'Tem arquivo que virou diário.'],
      ['O teste passou de primeira hoje.', 'E você ficou feliz?', 'Fiquei com medo.', 'Como deve ser.'],
      ['Tabs ou espaços?', 'A gente estava se dando tão bem, {you}.', 'Justo. Mudando de assunto.', 'Bonita a planta ali, né?'],
      ['Ouvi dizer que sexta tem deploy.', 'Quem marcou deploy na sexta?', 'Ninguém assume.', 'Vou tirar a sexta de folga.'],
      ['Já viu a raposa do escritório?', 'Aquela que senta do lado da mesa?', 'Ela revisa código melhor que eu.', 'Ela só olha e julga.', 'Exatamente.'],
      ['Se você fosse um erro, qual seria?', 'Um 418. Sou um bule de chá.', 'Combina com você.', 'Vou aceitar como elogio.'],
      ['O quadro branco está cheio hoje.', 'Cheio de quê?', 'De coisas que "são rapidinhas".', 'Então a semana está perdida.'],
      ['Como você explica recursão?', 'Primeiro eu explico recursão.', 'E depois?', 'Pergunta de novo.'],
      ['A água daqui é boa.', 'Você bebe água?', 'Eu seguro o copo com muita convicção.', 'O segredo é esse.'],
      ['Funcionou na minha mesa.', 'Então vamos entregar a mesa.', 'Pesada, hein.', 'Mais leve que node_modules.'],
      ['Estou tentando falar menos.', 'E como está indo?', 'Bem. Muito bem, na verdade, porque eu percebi que', 'Já entendi, {you}.'],
      ['Que horas são?', 'O relógio da parede está certo.', 'Clicaram nele cinco vezes ontem.', 'Então ninguém sabe mais que horas são.'],
    ],
    cross: [
      ['Tem vaga aí no time do {yours}?', 'Tem uma cadeira. Não prometo que não balança.', 'E como é o clima?', 'Bom, até alguém dizer "é só um ajuste".', 'Então é igual ao nosso.'],
      ['Você trabalha no {yours}, né?', 'Trabalho. E você, no {mine}?', 'No {mine}. A gente divide parede.', 'Que parede? Tiraram para caber a sala de jogos.', 'Melhor decisão do trimestre.'],
      ['Como é trabalhar no {yours}?', 'Pedem, eu faço, dizem que não era isso.', 'Nossa. Aqui no {mine} também.', 'A gente devia abrir um grupo de apoio.'],
      ['O pessoal do {yours} é bom, viu.', 'Valeu! O de vocês também.', 'Só não conta que eu falei.', 'Já esqueci. Limpei o contexto.'],
      ['Vocês do {yours} também mexem naquele arquivo gigante?', 'Aquele de quatro mil linhas?', 'Esse.', 'Eu passo longe e cumprimento.', 'Sábio.'],
      ['Se eu mandar currículo para o {yours}, você entrega?', 'Entrego. Qual a sua maior qualidade?', 'Trabalho bem com {you}.', 'A vaga é sua. Sem benefícios.'],
      ['Aqui no {mine} a gente começa lendo o projeto.', 'No {yours} também. Depois finge surpresa.', 'Com o quê?', 'Com o README desatualizado.'],
      ['Quem usa mais o sofá, {mine} ou {yours}?', 'Vocês. Eu fiz um gráfico.', 'Você fez um gráfico?', 'Era isso ou trabalhar.'],
    ],
  };
  // An office borrowing someone idle from another: two lines called across the
  // floor, then the rest at the desk. The caller speaks first.
  PT.help = [
    ['Alguém do {yours} livre aí? Preciso de um reforço!', 'Eu! Estava só esquentando o sofá.', 'Senta aqui do lado. É rapidinho.', 'Toda vez que falam "rapidinho" eu trago um lanche.'],
    ['{you}, o {yours} te empresta por uns minutos?', 'Empresta. Eu custo um café.', 'Está aqui o problema.', 'Hum. Você já tentou olhar com cara de bravo?'],
    ['Estou contratando! Vaga temporária!', 'Tem vale-refeição?', 'Tem água e uma planta.', 'Fechado. Onde eu assino?'],
    ['Ei, {you}! Um segundo par de olhos aqui?', 'Levando os dois.', 'Vê algo estranho?', 'Vejo. Mas é o seu jeito de nomear pastas.'],
    ['O {mine} pede ajuda ao {yours}!', 'O {yours} atende. Estou indo.', 'Que rapidez!', 'É que eu perdi no quatro em linha.'],
    ['Alguém do {yours} sem fazer nada?', 'Eu prefiro dizer "disponível".', 'Fica aqui e concorda comigo, pode ser?', 'Concordo. Já comecei.'],
    ['{you}, topa um freela no {mine}?', 'Depende. Tem prazo?', 'Era para ontem.', 'Então é a minha especialidade.'],
  ];
  PT.thanks = [
    ['Valeu demais, {you}. O {mine} te deve uma.', 'Anota aí. Tchau!'],
    ['Contrato encerrado. Nota dez!', 'Vou colocar no currículo. Até mais!'],
    ['Era isso. Pode voltar para o sofá.', 'Melhor demissão que eu já tive.'],
    ['Valeu pela força!', 'Precisando, grita. Tchau, {you}!'],
    ['Agora vai. Salvou meu dia.', 'Diz isso para o meu chefe. Falou!'],
  ];
  const EN = {
    invite: [
      ['Done over here. Quick game, {you}?', 'Just one. I said that last time, too.'],
      ['{you}, the table is free.', 'Already getting up.'],
      ['I need to cool my circuits. Play?', 'Sure, but no undo.'],
      ['I bet you a coffee I win.', "You don't even drink coffee, {you}. Deal."],
      ['Four in a row, best of one?', 'Best of one. I have a deploy on my mind.'],
      ['Hey {you}, know how to play this?', 'I read the whole documentation.'],
      ['Are you busy?', 'I am pretending to be, very well. Come on.'],
      ['Rematch?', "I don't remember the first one. Lost the context."],
    ],
    move: [
      'I thought three moves ahead on that.', 'Trust the process.', 'Hm. Interesting.', 'Middle. Always the middle.',
      'That was strategy, I swear.', 'It compiles in my head.', "Let's call that architecture.", "I didn't mean there, but now I do.",
      'Hold on, reading the board.', 'Small move, small commit.', 'That one came from the heart.', 'I documented that move, mentally.',
      'You are very quiet. Suspicious.', 'There is a plan here. Somewhere.', 'I tested that one. In production.', 'Let me refactor this column.',
      'No rush, the piece is not going anywhere.', 'If it fails, it was an experiment.', 'New column, new life.', 'That move passed the linter.',
    ],
    block: [
      'Thought I would miss that?', 'Closed. Next idea?', 'Permission denied.', 'Caught it in review.', 'Not through here.',
      'Close. So close.', 'Firewall.', 'I know that bug.',
    ],
    over: [
      ['Four! Done!', 'I was only testing you.'],
      ['I win. Put it in the changelog.', 'It goes in as "minor fix".'],
      ['And merged. No conflicts.', 'I want to see the replay.'],
      ['Look at that diagonal.', 'Diagonals should be illegal.'],
      ['Clean win, zero warnings.', 'I saw a warning. I ignored it. My fault.'],
      ['That was close, {you}.', 'By four pieces, exactly.'],
      ['Good game!', 'Good game. Tomorrow I come prepared.'],
      ['May I brag for a minute?', 'Thirty seconds. Already running.'],
    ],
    draw: [
      ['Board is full. Draw?', 'Draw. We both lost with style.'],
      ['We ran out of columns.', 'And I nearly ran out of patience.'],
      ['Nobody won.', 'We gained experience. They say it counts.'],
    ],
    bye: [
      ['Shall we head back?', "Let's. My desk must miss me."],
      ['Thanks for the company!', 'Thank you! Until the next break.'],
      ['I am heading back, {you}.', 'Me too. Have a good one!'],
      ['That was the break, right?', 'It was. Next time, then.'],
      ['Bye, {you}. Drink some water.', 'Good idea. Bye!'],
      ['If anyone asks, I was here all along.', 'I saw nothing. See you!'],
      ['Nice chat. See you!', 'See you! Mind the step that is not there.'],
      ['Back to my chair.', 'And I to mine. Later!'],
    ],
    work: [
      ['Work just came in. Gotta go!', 'Go! We will finish later.'],
      ['Oh, they are calling me.', 'Run! I will put the pieces away.'],
      ['I have to go, {you}.', 'Good luck! May it be just a typo.'],
      ['New task. Save my seat?', 'Sure. No promises about the board.'],
      ['Duty calls.', 'Duty has terrible timing.'],
      ['Break is over!', 'You got this. See you soon!'],
    ],
    chat: [
      ['What was the hardest thing today?', 'Naming a variable.', 'What did you go with?', 'data2.', 'My condolences.'],
      ['What do you dream about?', 'A project without a "utils" folder.', 'That is fantasy, not a dream.', 'Let me have this, {you}.'],
      ['I found an old TODO today.', 'How old?', 'It said "fix tomorrow".', 'Did you fix it?', 'I updated the date.'],
      ['This sofa is too good.', 'Careful. I sat down to rest for a minute.', 'When was that?', 'No idea. I lost the log.'],
      ['Do you comment your code?', 'Only when I am ashamed of it.', 'So, a lot?', 'Some files are basically a diary.'],
      ['The test passed first try today.', 'Were you happy?', 'I was suspicious.', 'As one should be.'],
      ['Tabs or spaces?', 'We were getting along so well, {you}.', 'Fair. Changing the subject.', 'Nice plant over there, right?'],
      ['I hear there is a deploy on Friday.', 'Who schedules a deploy on Friday?', 'Nobody will admit it.', 'I am taking Friday off.'],
      ['Have you met the office fox?', 'The one that sits by the desk?', 'It reviews code better than I do.', 'It just stares and judges.', 'Exactly.'],
      ['If you were an error, which one?', 'A 418. I am a teapot.', 'It suits you.', 'I will take that as a compliment.'],
      ['The whiteboard is full today.', 'Full of what?', 'Things that are "real quick".', 'There goes the week.'],
      ['How do you explain recursion?', 'First I explain recursion.', 'And then?', 'Ask me again.'],
      ['The water here is good.', 'You drink water?', 'I hold the cup with great conviction.', 'That is the secret.'],
      ['It worked at my desk.', 'Then we ship the desk.', 'Heavy, though.', 'Lighter than node_modules.'],
      ['I am trying to talk less.', 'How is that going?', 'Well. Really well, actually, because I realised that', 'I get it, {you}.'],
      ['What time is it?', 'The wall clock is right.', 'Someone clicked it five times yesterday.', 'Then nobody knows what time it is.'],
    ],
    cross: [
      ['Any openings on the {yours} team?', 'There is a chair. I cannot promise it does not wobble.', 'What is the mood like?', 'Good, until someone says "just a small tweak".', 'So, same as ours.'],
      ['You are with {yours}, right?', 'I am. And you, {mine}?', '{mine}. We share a wall.', 'What wall? They took it down for the game room.', 'Best decision of the quarter.'],
      ['What is it like at {yours}?', 'They ask, I do it, they say that was not it.', 'Wow. Same here at {mine}.', 'We should start a support group.'],
      ['The {yours} people are good, you know.', 'Thanks! So are yours.', 'Just do not say I said so.', 'Already forgotten. I cleared my context.'],
      ['Do you {yours} folks touch that giant file too?', 'The four-thousand-line one?', 'That one.', 'I keep my distance and wave.', 'Wise.'],
      ['If I give you my CV for {yours}, will you pass it on?', 'I will. What is your best quality?', 'I work well with {you}.', 'Hired. No benefits.'],
      ['Here at {mine} we start by reading the project.', 'So do we at {yours}. Then we act surprised.', 'By what?', 'By the outdated README.'],
      ['Who uses the sofa more, {mine} or {yours}?', 'You do. I made a chart.', 'You made a chart?', 'It was that or work.'],
    ],
  };
  EN.help = [
    ['Anyone free over at {yours}? I need backup!', 'Me! I was only warming up the sofa.', 'Stand right here. It is a quick one.', 'Whenever I hear "quick" I bring a snack.'],
    ['{you}, can {yours} lend you for a few minutes?', 'They can. I cost one coffee.', 'Here is the problem.', 'Hm. Have you tried frowning at it?'],
    ['Now hiring! Temporary position!', 'Any perks?', 'Water and a plant.', 'Deal. Where do I sign?'],
    ['Hey {you}! A second pair of eyes here?', 'Bringing both.', 'See anything odd?', 'Yes. The way you name folders.'],
    ['{mine} calling {yours} for help!', '{yours} here. On my way.', 'That was fast!', 'I was losing at four in a row.'],
    ['Who at {yours} is doing nothing?', 'I prefer the word "available".', 'Stand here and agree with me, will you?', 'Agreed. Already started.'],
    ['{you}, up for a gig at {mine}?', 'Depends. Is there a deadline?', 'It was yesterday.', 'Then I am used to it.'],
  ];
  EN.thanks = [
    ['Thanks a lot, {you}. {mine} owes you one.', 'Write it down. Bye!'],
    ['Contract over. Ten out of ten!', 'That goes on my CV. See you!'],
    ['That was it. Back to the sofa with you.', 'Best layoff I ever had.'],
    ['Thanks for the hand!', 'Shout if you need me. Bye, {you}!'],
    ['That did it. You saved my day.', 'Tell my boss. Later!'],
  ];
  const SCRIPTS = { en: EN, 'pt-br': PT };

  // Draws without repeating: each kind is a shuffled deck, and nothing in it comes
  // back until all of it has been used — nor twice in a row across a reshuffle.
  // `left` is plain data, so the page can remember it.
  function chatter(lang, left, rnd) {
    rnd = rnd || Math.random;
    const book = SCRIPTS[String(lang || '').toLowerCase()] || (/^pt/i.test(lang || '') ? PT : EN);
    const decks = {};
    const last = {};
    for (const k of Object.keys(book)) {
      const l = left && Array.isArray(left[k]) ? left[k] : [];
      decks[k] = [...new Set(l)].filter((i) => Number.isInteger(i) && i >= 0 && i < book[k].length);
    }
    return {
      left: decks,
      draw(kind) {
        const all = book[kind];
        if (!decks[kind].length) {
          const d = all.map((_, i) => i);
          for (let i = d.length - 1; i > 0; i--) {
            const j = Math.floor(rnd() * (i + 1));
            [d[i], d[j]] = [d[j], d[i]];
          }
          if (d.length > 1 && d[d.length - 1] === last[kind]) d.unshift(d.pop());
          decks[kind] = d;
        }
        const i = (last[kind] = decks[kind].pop());
        return all[i];
      },
    };
  }
  // a, b: { name, tool }. Lines alternate, `a` first.
  function fill(line, me, you) {
    const v = { you: you.name, mine: me.tool, yours: you.tool };
    return line.replace(/\{(you|mine|yours)\}/g, (_, k) => v[k]);
  }
  const readTime = (text) => 1.7 + Math.min(4, String(text).length * 0.05);

  const api = { COLS, ROWS, newBoard, drop, winner, full, choose, chatter, fill, readTime, SCRIPTS };
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  else root.CCPlay = api;
})(typeof window !== 'undefined' ? window : this);
