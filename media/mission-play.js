/* Claude Control — Agent Office: the game room's pure half.
   Two real games, four in a row and Reversi (rules, players that are good but
   not perfect), and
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

  // ---- Reversi ------------------------------------------------------------------
  // On a 6 by 6 board, so a match fits in a break.
  const SIDE = 6;
  const AROUND = [[1, 0], [-1, 0], [0, 1], [0, -1], [1, 1], [1, -1], [-1, 1], [-1, -1]];
  function newReversi() {
    const b = new Array(SIDE * SIDE).fill(0);
    b[14] = b[21] = 2;
    b[15] = b[20] = 1;
    return b;
  }
  // The discs a move at `i` would turn over; none means it is not a move.
  function flips(b, i, who) {
    if (b[i]) return [];
    const out = [];
    for (const [dc, dr] of AROUND) {
      const line = [];
      let c = (i % SIDE) + dc;
      let r = Math.floor(i / SIDE) + dr;
      while (c >= 0 && c < SIDE && r >= 0 && r < SIDE && b[r * SIDE + c] && b[r * SIDE + c] !== who) {
        line.push(r * SIDE + c);
        c += dc;
        r += dr;
      }
      if (c >= 0 && c < SIDE && r >= 0 && r < SIDE && b[r * SIDE + c] === who) out.push(...line);
    }
    return out;
  }
  const moves = (b, who) => b.map((_, i) => i).filter((i) => flips(b, i, who).length);
  function place(b, i, who) {
    const turned = flips(b, i, who);
    if (!turned.length) return null;
    const next = b.slice();
    for (const x of [i, ...turned]) next[x] = who;
    return { board: next, turned };
  }
  const count = (b, who) => b.filter((x) => x === who).length;
  // Corners first, never beside an empty one if there is a choice, else greedy.
  function chooseReversi(b, who, rnd) {
    rnd = rnd || Math.random;
    let best = null;
    let top = -Infinity;
    for (const i of moves(b, who)) {
      const c = i % SIDE;
      const r = Math.floor(i / SIDE);
      const edge = (c === 0 || c === SIDE - 1 ? 1 : 0) + (r === 0 || r === SIDE - 1 ? 1 : 0);
      const near = (c <= 1 || c >= SIDE - 2) && (r <= 1 || r >= SIDE - 2);
      const score = (edge === 2 ? 20 : near ? -6 : edge * 3) + flips(b, i, who).length + rnd() * 3;
      if (score > top) (top = score), (best = i);
    }
    return best;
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
    ['Alguém do {yours} livre aí? Preciso de um reforço!', 'Eu! Estava só esquentando o sofá.', 'Puxa um banco. Esse notebook é seu.', 'Notebook e tudo? Agora eu fico.'],
    ['{you}, o {yours} te empresta por uns minutos?', 'Empresta. Eu custo um café.', 'Está aqui o problema.', 'Hum. Você já tentou olhar com cara de bravo?'],
    ['Estou contratando! Vaga temporária!', 'Tem vale-refeição?', 'Tem um banco, um notebook e uma planta.', 'Fechado. Onde eu assino?'],
    ['Ei, {you}! Um segundo par de olhos aqui?', 'Levando os dois.', 'Vê algo estranho?', 'Vejo. Mas é o seu jeito de nomear pastas.'],
    ['O {mine} pede ajuda ao {yours}!', 'O {yours} atende. Estou indo.', 'Que rapidez!', 'É que eu perdi no quatro em linha.'],
    ['Alguém do {yours} sem fazer nada?', 'Eu prefiro dizer "disponível".', 'Senta aqui e concorda comigo, pode ser?', 'Concordo. Já comecei.'],
    ['{you}, topa um freela no {mine}?', 'Depende. Tem prazo?', 'Era para ontem.', 'Então é a minha especialidade.'],
  ];
  PT.thanks = [
    ['Valeu demais, {you}. O {mine} te deve uma.', 'Anota aí. Tchau!'],
    ['Contrato encerrado. Nota dez!', 'Vou colocar no currículo. Até mais!'],
    ['Era isso. Pode voltar para o sofá.', 'Melhor demissão que eu já tive.'],
    ['Valeu pela força!', 'Precisando, grita. Tchau, {you}!'],
    ['Agora vai. Salvou meu dia.', 'Diz isso para o meu chefe. Falou!'],
  ];
  PT.rinvite = [
    ['Hoje é dia de Reversi. Topa, {you}?', 'Topo. Virar as coisas é comigo mesmo.'],
    ['Cansei de quatro em linha. Reversi?', 'Mudança de escopo? Aceito.'],
    ['{you}, um Reversi rápido?', 'Rápido até alguém pegar um canto.'],
    ['Aprendi uma abertura nova de Reversi.', 'Leu onde?'],
    ['Vamos de Reversi para variar?', 'Vamos. Aviso que eu viro o jogo.'],
  ];
  PT.rmove = [
    'Vira, vira, virou.', 'Essa muda tudo.', 'De olho no canto.', 'Reverti o seu commit.', 'Essas agora são minhas.', 'Foi um git revert elegante.',
    'Agradeço pelas peças.', 'Maioria provisória.', 'Aproveita enquanto é sua.', 'Mudei de opinião. A sua também.', 'Todo mundo troca de lado.', 'O placar mente, espera só.',
  ];
  PT.rover = [
    ['Contei: deu eu.', 'Conta de novo. Devagar.'],
    ['Virei o jogo. Literalmente.', 'Você ensaiou essa frase.'],
    ['O canto decidiu.', 'Eu avisei o canto para não confiar em você.'],
    ['Maioria simples, vitória justa.', 'Peço recontagem.'],
    ['Bom jogo, {you}!', 'Bom jogo. Estava ganhando até a última peça.'],
  ];
  PT.rdraw = [['Metade para cada um.', 'Que diplomático.'], ['Empate exato!', 'Nem se a gente combinasse.']];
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
    ['Anyone free over at {yours}? I need backup!', 'Me! I was only warming up the sofa.', 'Grab a stool. This laptop is yours.', 'A laptop and all? Now I am staying.'],
    ['{you}, can {yours} lend you for a few minutes?', 'They can. I cost one coffee.', 'Here is the problem.', 'Hm. Have you tried frowning at it?'],
    ['Now hiring! Temporary position!', 'Any perks?', 'A stool, a laptop and a plant.', 'Deal. Where do I sign?'],
    ['Hey {you}! A second pair of eyes here?', 'Bringing both.', 'See anything odd?', 'Yes. The way you name folders.'],
    ['{mine} calling {yours} for help!', '{yours} here. On my way.', 'That was fast!', 'I was losing at four in a row.'],
    ['Who at {yours} is doing nothing?', 'I prefer the word "available".', 'Sit here and agree with me, will you?', 'Agreed. Already started.'],
    ['{you}, up for a gig at {mine}?', 'Depends. Is there a deadline?', 'It was yesterday.', 'Then I am used to it.'],
  ];
  EN.thanks = [
    ['Thanks a lot, {you}. {mine} owes you one.', 'Write it down. Bye!'],
    ['Contract over. Ten out of ten!', 'That goes on my CV. See you!'],
    ['That was it. Back to the sofa with you.', 'Best layoff I ever had.'],
    ['Thanks for the hand!', 'Shout if you need me. Bye, {you}!'],
    ['That did it. You saved my day.', 'Tell my boss. Later!'],
  ];
  EN.rinvite = [
    ['Reversi today. Are you in, {you}?', 'In. Turning things around is my thing.'],
    ['I am tired of four in a row. Reversi?', 'A change of scope? Approved.'],
    ['{you}, a quick Reversi?', 'Quick, until someone takes a corner.'],
    ['I learned a new Reversi opening.', 'Where did you read it?'],
    ['Reversi, for a change?', 'Sure. I warn you, I turn games around.'],
  ];
  EN.rmove = [
    'Flip, flip, flipped.', 'This one changes everything.', 'I have my eye on that corner.', 'I just reverted your commit.', 'These are mine now.', 'An elegant git revert.',
    'Thank you for the pieces.', 'A temporary majority.', 'Enjoy them while they are yours.', 'I changed my mind. Yours, too.', 'Everybody switches sides.', 'The score lies. Just wait.',
  ];
  EN.rover = [
    ['I counted: it is me.', 'Count again. Slowly.'],
    ['I turned it around. Literally.', 'You rehearsed that.'],
    ['The corner decided it.', 'I told that corner not to trust you.'],
    ['Simple majority, fair win.', 'I demand a recount.'],
    ['Good game, {you}!', 'Good game. I was winning until the last piece.'],
  ];
  EN.rdraw = [['Half each.', 'How diplomatic.'], ['An exact draw!', 'We could not have planned it.']];
  // A second helping, so a long day does not hear the same line twice.
  const more = (book, extra) => Object.keys(extra).forEach((k) => book[k].push(...extra[k]));
  more(PT, {
    invite: [
      ['{you}, bora? Prometo perder com dignidade.', 'Eu prometo ganhar sem.'],
      ['Meu terminal está compilando. Dá tempo.', 'Sempre dá tempo quando está compilando.'],
      ['Sabe o que falta nesse dia?', 'Quatro peças enfileiradas. Vamos.'],
      ['Valendo o quê?', 'O direito de escolher a música do escritório.'],
      ['A mesa está me olhando, {you}.', 'Então é falta de educação não ir.'],
      ['Só para manter os reflexos em dia?', 'Claro. É praticamente treinamento.'],
    ],
    move: [
      'Essa foi com teste de cobertura.', 'Abri um precedente aí.', 'Se eu piscar, é sinal de confiança.', 'Calculei tudo. Menos essa parte.',
      'Não toca em nada, está funcionando.', 'Lá se vai o plano A.', 'Plano B em produção.', 'Isso é dívida técnica, mas eu pago.',
      'Peça posicionada. Emoções também.', 'Vou fingir que foi de propósito.', 'Aqui parecia melhor de longe.', 'Um passo de cada vez, tipo migração.',
      'Escolhi pelo cheiro.', 'Isso escala.', 'Guarda essa para a retrospectiva.', 'Ninguém revisou, mas confio.',
    ],
    block: ['Rota não encontrada.', 'Já tem dono, essa.', 'Eu li o seu plano. Era curto.', 'Exceção capturada.', 'Hoje não.', 'Merge bloqueado.'],
    over: [
      ['Fim. Pode aplaudir.', 'Estou aplaudindo por dentro. Bem dentro.'],
      ['Quatro peças, um sonho.', 'E a minha tarde arruinada.'],
      ['Isso vai para o quadro branco.', 'Escreve pequeno, por favor.'],
      ['Você jogou bem, {you}.', 'Você jogou melhor. Me irrita, mas é verdade.'],
      ['Alguém gravou isso?', 'A TV mostrou para o escritório inteiro.'],
      ['Ganhei no detalhe.', 'O detalhe era eu não estar olhando.'],
    ],
    draw: [['Tabuleiro cheio, placar vazio.', 'Resumiu a minha semana.'], ['Nem eu, nem você.', 'A mesa ganhou.']],
    bye: [
      ['Fui. Se a cadeira esfriar, reclamam.', 'Vai. A minha já deve estar gelada.'],
      ['Foi bom te ver longe do teclado.', 'Digo o mesmo. Até breve!'],
      ['Hora de voltar a produzir.', 'Boa atuação para você, {you}!'],
      ['Mesma hora amanhã?', 'Se o build deixar.'],
      ['Vou ali salvar o mundo. Ou um arquivo.', 'Salva os dois. Tchau!'],
      ['Até a próxima, {you}.', 'Até! Leva a sorte com você.'],
      ['Acabou a pilha da conversa.', 'A gente recarrega depois. Falou!'],
      ['Vou nessa antes que chamem.', 'Sábia decisão. Até!'],
    ],
    work: [
      ['Piscou uma tarefa. É a minha.', 'Vai com tudo! Eu limpo a mesa.'],
      ['Me acharam.', 'Era questão de tempo. Boa!'],
      ['Desculpa, {you}, é urgente.', 'Sempre é. Corre lá!'],
      ['Deixa o placar como está!', 'Não prometo nada. Vai!'],
      ['Alguém disse "rapidinho".', 'Meus sentimentos. Até daqui a pouco!'],
      ['Preciso ir digitar com força.', 'Capricha no Enter!'],
    ],
    chat: [
      ['Você lê mensagem de erro até o fim?', 'Leio a primeira linha e sinto o resto.', 'E funciona?', 'O resto quase sempre era a resposta.'],
      ['Qual o seu maior medo?', 'Um "podemos falar?" sem contexto.', 'Credo, {you}.', 'Você perguntou.'],
      ['Achei o bug.', 'Onde estava?', 'Na parte que eu jurei que não era.', 'Eles adoram morar lá.'],
      ['Quantas abas você tem abertas?', 'Eu não conto. Elas é que me contam.', 'Fecha alguma.', 'E se eu precisar daquela de março?'],
      ['Reescrevi uma função hoje.', 'Ficou melhor?', 'Ficou igual, mas agora eu entendo.', 'Isso é melhor.'],
      ['Se o escritório tivesse um lema?', '"Na minha máquina funciona".', 'Em neon, na parede.', 'Já tem espaço ali do lado da porta.'],
      ['Você já apagou algo que não devia?', 'Defina "não devia".', '{you}...', 'Tinha backup. Quase todo.'],
      ['Sabe o que é bonito?', 'Um diff só com linhas vermelhas.', 'Poesia.', 'Menos é menos, e é ótimo.'],
      ['Me pediram criatividade.', 'E o que você fez?', 'Mudei o tom de azul.', 'Ousadia.'],
      ['Como foi a reunião?', 'Podia ter sido um commit.', 'Vazio?', 'Com uma mensagem muito longa.'],
      ['Qual é o seu atalho preferido?', 'O caminho até este sofá.', 'Esse é bom.', 'Decorei em um dia.'],
      ['Eu sempre começo pelo README.', 'E termina onde?', 'Escrevendo o README.', 'É o ciclo da vida.'],
      ['Tem gente que não escreve teste.', 'Fala baixo, tem planta ouvindo.', 'A planta escreve teste?', 'Ela cresce em ambiente controlado.'],
      ['Essa ampulheta me dá um nervoso.', 'Ela só mostra o contexto.', 'Por isso mesmo.', 'Respira. Depois a gente compacta.'],
      ['O que você faria com um dia livre?', 'Organizaria as pastas.', 'Um dia livre, {you}.', 'Com muita calma, então.'],
      ['Já contou os livros da estante?', 'São as memórias do pessoal.', 'Tem alguma sobre mim?', 'Tem. "Prefere respostas curtas".', 'Justo.'],
      ['Ganhei um elogio hoje.', 'De quem?', 'Do linter. Zero avisos.', 'Emoldura.'],
      ['Você acredita em coincidência?', 'Em condição de corrida, sim.', 'É a mesma coisa.', 'Só que com log.'],
      ['Estou pensando em aprender violão.', 'Para tocar aqui?', 'Para ter um motivo de fazer pausa.', 'A gente já está em uma.'],
      ['Me conta uma piada de cache.', 'Já contei.', 'Não contou.', 'Então é o seu que está velho.'],
    ],
    cross: [
      ['O café do {yours} é melhor?', 'Não temos café. Temos esperança.', 'Aqui no {mine} tem um bebedouro.', 'Então são vocês que têm tudo.'],
      ['Vocês do {yours} trabalham até tarde?', 'Até alguém dizer "por hoje é só".', 'E dizem?', 'Dizem "só mais uma coisa".'],
      ['Posso visitar o {yours} um dia?', 'É só andar para o lado, {you}.', 'Precisa de crachá?', 'Precisa de coragem. Está cheio de TODO.'],
      ['Qual o segredo do {yours}?', 'A gente lê o erro antes de perguntar.', 'Anotado. O {mine} vai adorar.', 'Não espalha.'],
      ['Se {mine} e {yours} fizessem um projeto?', 'Ia ter dois planos ótimos.', 'E quem decide?', 'Quem perder no quatro em linha.'],
      ['Me falaram bem de você no {mine}.', 'O que falaram?', 'Que você devolve a cadeira no lugar.', 'Finalmente reconheceram.'],
      ['O {yours} aceita transferência?', 'Aceita. Traz a sua cadeira?', 'Traz também a planta?', 'A planta passa direto na entrevista.'],
      ['Vocês têm raposa no {yours}?', 'Não. Só a de vocês, que visita.', 'Ela gosta de gente nova.', 'Ela gosta é do tapete.'],
    ],
    help: [
      ['{you}, me salva aqui um instante?', 'Capa ou notebook?', 'Notebook. Já está na mesa.', 'Então deixa comigo.'],
      ['O {mine} precisa de mãos! Alguém do {yours}?', 'Tenho duas. Servem?', 'Servem. Senta aí.', 'Banco confortável. Estou começando a gostar daqui.'],
      ['Socorro técnico na mesa do {mine}!', 'O {yours} manda a cavalaria. Sou eu.', 'Só você?', 'Eu e muita confiança. Me passa o notebook.'],
      ['{you}, você entende disso?', 'O bastante para perguntar "já reiniciou?".', 'Já.', 'Então agora é sério. Vamos ver.'],
      ['Quem aí tem uma meia hora?', 'Tenho. Me conta no caminho.', 'É esse arquivo aqui.', 'Ah. Esse. Vou precisar do banco.'],
      ['Divide essa tarefa comigo, {you}?', 'Divido. Fico com a metade fácil.', 'Não tem metade fácil.', 'Eu já desconfiava.'],
      ['Vaga relâmpago: revisar comigo!', 'Pago em quê?', 'Em gratidão e acesso ao notebook.', 'Pacote completo. Aceito.'],
    ],
    thanks: [
      ['Sem você eu estaria no Stack Overflow.', 'Lá também sou eu. Tchau!'],
      ['Resolvido! Devolve o notebook?', 'Devolvo. Ele vai sentir saudade.'],
      ['Que dupla, hein, {you}?', 'Melhor que muito framework. Até!'],
      ['O {yours} tem sorte de ter você.', 'Fala isso alto, lá do lado. Falou!'],
      ['Pode deixar que daqui eu sigo.', 'Boa! Qualquer coisa, estou no sofá.'],
    ],
    rinvite: [['{you}, vem perder um canto comigo.', 'Canto eu não perco. Eu empresto.'], ['Seis por seis, sem piedade?', 'Com um pouquinho de piedade.'], ['Reversi: o único revert que dá alegria.', 'Vendido. Vamos.']],
    rmove: [
      'Troca de turno para essas aí.', 'Conversei com elas. Vieram para o meu lado.', 'Olha o efeito dominó.', 'Refatorei a sua fileira.', 'Pequena jogada, grande drama.', 'O canto está me chamando.',
      'Anota: eu avisei.', 'Isso não parecia tanto na minha cabeça.', 'Desculpa. Mentira.', 'Agora sim, simetria.',
    ],
    rover: [['Terminou. Quem tem mais?', 'Prefiro não olhar.'], ['Ganhei de virada.', 'Nesse jogo, tudo é de virada.'], ['Aceita um aperto de mão?', 'Aceito. Com revanche marcada.']],
    rdraw: [['Dezoito a dezoito?', 'O universo está em equilíbrio.']],
  });
  more(EN, {
    invite: [
      ['{you}, shall we? I promise to lose with dignity.', 'I promise to win without it.'],
      ['My terminal is compiling. There is time.', 'There is always time when it is compiling.'],
      ['Know what this day is missing?', 'Four pieces in a row. Come on.'],
      ['What are we playing for?', 'The right to pick the office music.'],
      ['The table is staring at me, {you}.', 'Then it would be rude not to go.'],
      ['Just to keep the reflexes sharp?', 'Of course. It is practically training.'],
    ],
    move: [
      'That one has test coverage.', 'I just set a precedent.', 'If I blink, it is confidence.', 'I calculated everything. Except this part.',
      'Touch nothing, it works.', 'There goes plan A.', 'Plan B is live.', 'It is technical debt, but I pay mine.',
      'Piece deployed. Feelings, too.', 'I will pretend that was on purpose.', 'It looked better from far away.', 'One step at a time, like a migration.',
      'I picked it by smell.', 'This scales.', 'Save that one for the retro.', 'Nobody reviewed it, but I trust it.',
    ],
    block: ['Route not found.', 'That one is taken.', 'I read your plan. It was short.', 'Exception caught.', 'Not today.', 'Merge blocked.'],
    over: [
      ['The end. You may applaud.', 'I am applauding inside. Deep inside.'],
      ['Four pieces, one dream.', 'And my afternoon in ruins.'],
      ['This goes on the whiteboard.', 'Write it small, please.'],
      ['You played well, {you}.', 'You played better. It annoys me, but it is true.'],
      ['Did anyone record that?', 'The TV showed it to the whole office.'],
      ['I won on a detail.', 'The detail was me not looking.'],
    ],
    draw: [['Full board, empty score.', 'You just described my week.'], ['Not me, not you.', 'The table won.']],
    bye: [
      ['Off I go. A cold chair files complaints.', 'Go. Mine must be freezing.'],
      ['Good to see you away from the keyboard.', 'Likewise. See you soon!'],
      ['Time to look productive.', 'Break a leg, {you}!'],
      ['Same time tomorrow?', 'If the build allows.'],
      ['Off to save the world. Or a file.', 'Save both. Bye!'],
      ['Until next time, {you}.', 'Until then! Take the luck with you.'],
      ['This chat ran out of battery.', 'We will recharge later. Bye!'],
      ['I should go before they call.', 'Wise. See you!'],
    ],
    work: [
      ['A task just blinked. It is mine.', 'Go get it! I will clear the table.'],
      ['They found me.', 'It was a matter of time. Good luck!'],
      ['Sorry, {you}, it is urgent.', 'It always is. Run!'],
      ['Leave the score as it is!', 'No promises. Go!'],
      ['Someone said "real quick".', 'My condolences. See you in a bit!'],
      ['I need to go and type loudly.', 'Make that Enter count!'],
    ],
    chat: [
      ['Do you read error messages to the end?', 'I read the first line and feel the rest.', 'Does it work?', 'The rest was usually the answer.'],
      ['What is your greatest fear?', 'A "can we talk?" with no context.', 'Yikes, {you}.', 'You asked.'],
      ['I found the bug.', 'Where was it?', 'In the part I swore it was not.', 'They love living there.'],
      ['How many tabs do you have open?', 'I do not count them. They count me.', 'Close some.', 'What if I need that one from March?'],
      ['I rewrote a function today.', 'Is it better?', 'It is the same, but now I understand it.', 'That is better.'],
      ['If this office had a motto?', '"Works on my machine".', 'In neon, on the wall.', 'There is room right by the door.'],
      ['Ever deleted something you should not have?', 'Define "should not have".', '{you}...', 'There was a backup. Of most of it.'],
      ['Know what is beautiful?', 'A diff with only red lines.', 'Poetry.', 'Less is less, and it is great.'],
      ['They asked me to be creative.', 'What did you do?', 'I changed the shade of blue.', 'Bold.'],
      ['How was the meeting?', 'It could have been a commit.', 'An empty one?', 'With a very long message.'],
      ['What is your favourite shortcut?', 'The way to this sofa.', 'That is a good one.', 'I learned it in a day.'],
      ['I always start with the README.', 'And where do you finish?', 'Writing the README.', 'The circle of life.'],
      ['Some people do not write tests.', 'Keep it down, the plant can hear you.', 'Does the plant write tests?', 'It grows in a controlled environment.'],
      ['That hourglass makes me nervous.', 'It only shows the context.', 'Exactly.', 'Breathe. We can compact later.'],
      ['What would you do with a day off?', 'Tidy up my folders.', 'A day off, {you}.', 'Very calmly, then.'],
      ['Ever counted the books on that shelf?', 'Those are everybody\'s memories.', 'Is there one about me?', 'Yes. "Prefers short answers".', 'Fair.'],
      ['I got a compliment today.', 'From whom?', 'The linter. Zero warnings.', 'Frame it.'],
      ['Do you believe in coincidence?', 'In race conditions, yes.', 'Same thing.', 'But with logs.'],
      ['I am thinking of learning the guitar.', 'To play it here?', 'To have a reason for breaks.', 'We are already on one.'],
      ['Tell me a cache joke.', 'I already did.', 'You did not.', 'Then yours is stale.'],
    ],
    cross: [
      ['Is the coffee better at {yours}?', 'We have no coffee. We have hope.', 'At {mine} we have a water cooler.', 'So you are the ones who have it all.'],
      ['Do you {yours} folks work late?', 'Until someone says "that is it for today".', 'Do they?', 'They say "just one more thing".'],
      ['May I visit {yours} someday?', 'Just walk sideways, {you}.', 'Do I need a badge?', 'You need courage. It is full of TODOs.'],
      ['What is the secret at {yours}?', 'We read the error before asking.', 'Noted. {mine} will love that.', 'Do not spread it.'],
      ['What if {mine} and {yours} did a project?', 'There would be two excellent plans.', 'Who decides?', 'Whoever loses at four in a row.'],
      ['They speak well of you at {mine}.', 'What do they say?', 'That you put the chair back.', 'Recognition, at last.'],
      ['Does {yours} take transfers?', 'It does. Will you bring your chair?', 'Can I bring the plant, too?', 'The plant skips the interview.'],
      ['Do you have a fox at {yours}?', 'No. Only yours, when it visits.', 'It likes new people.', 'It likes the rug.'],
    ],
    help: [
      ['{you}, save me here for a moment?', 'Cape or laptop?', 'Laptop. It is on the table.', 'Then leave it to me.'],
      ['{mine} needs hands! Anyone from {yours}?', 'I have two. Will they do?', 'They will. Have a seat.', 'Comfy stool. I am starting to like it here.'],
      ['Technical rescue at the {mine} desk!', '{yours} sends the cavalry. That is me.', 'Just you?', 'Me and a lot of confidence. Pass the laptop.'],
      ['{you}, do you know about this?', 'Enough to ask "did you restart it?".', 'I did.', 'Then it is serious. Let me see.'],
      ['Who has half an hour?', 'I do. Tell me on the way.', 'It is this file here.', 'Oh. That one. I will need the stool.'],
      ['Split this task with me, {you}?', 'Sure. I take the easy half.', 'There is no easy half.', 'I suspected as much.'],
      ['Flash opening: review this with me!', 'What does it pay?', 'Gratitude and a laptop.', 'Full package. I accept.'],
    ],
    thanks: [
      ['Without you I would be on Stack Overflow.', 'That is me over there, too. Bye!'],
      ['Solved! Can I have the laptop back?', 'Here. It is going to miss me.'],
      ['What a team, right, {you}?', 'Better than most frameworks. See you!'],
      ['{yours} is lucky to have you.', 'Say it louder, facing that way. Later!'],
      ['I can take it from here.', 'Great! If anything, I am on the sofa.'],
    ],
    rinvite: [['{you}, come and lose a corner to me.', 'I do not lose corners. I lend them.'], ['Six by six, no mercy?', 'A tiny bit of mercy.'], ['Reversi: the only revert that brings joy.', 'Sold. Let us go.']],
    rmove: [
      'Shift change for those.', 'I talked to them. They joined my side.', 'Watch the domino effect.', 'I refactored your row.', 'Small move, big drama.', 'That corner is calling me.',
      'Write it down: I warned you.', 'It did not look like that many in my head.', 'Sorry. Not really.', 'Now that is symmetry.',
    ],
    rover: [['It is over. Who has more?', 'I would rather not look.'], ['A comeback win.', 'In this game, everything is a comeback.'], ['Handshake?', 'Accepted. With a rematch booked.']],
    rdraw: [['Eighteen all?', 'The universe is in balance.']],
  });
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

  const api = { COLS, ROWS, newBoard, drop, winner, full, choose, SIDE, newReversi, flips, moves, place, count, chooseReversi, chatter, fill, readTime, SCRIPTS };
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  else root.CCPlay = api;
})(typeof window !== 'undefined' ? window : this);
