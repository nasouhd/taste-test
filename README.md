# NasouNu

A multiplayer party game: guess what your friends love (or hate) most.

## Run it
    cd ~/taste-test
    python3 server.py

Open http://localhost:8000. Friends on the same Wi-Fi use the "Friends on Wi-Fi" address the server prints.

## Play online with anyone
    python3 server.py --online

This opens a free public HTTPS link through localhost.run using your Mac's built-in `ssh`, with no account needed.
Share the printed `https://….lhr.life` link. The link only works while your computer runs the server, and it changes each time you restart.

## Host it permanently (always-on link)
Push this folder to GitHub, then on https://render.com choose New → Blueprint and select the repo. `render.yaml` sets everything up.
Railway or Heroku-style hosts work too through the `Procfile`. The server reads the `PORT` variable the host provides.
Use `PORT=9000 python3 server.py` to change the port. No installs needed (Python 3.8+).

## Modes
- **Classic** – 5-card hand. The Chooser taps the submitted cards from worst to best. The worst pick earns 1 point and each step up earns 1 more, so the best pick earns N points when N cards were played. After each turn, everyone passes their leftover hand to the player on their left and draws back up to 5 (the host can switch passing off in the lobby).
- **Deluxe** – Same rules as Classic (hand of 5, pass left, rank worst to best), but each round has one category (Places, Foods, Activities, Entertainment, Animals, Things) and every card in that round comes from it. A new round deals everyone a fresh hand from the next category. The host picks each round's category or leaves it random.
- **Prompts** – Favorites, Least favorite, Alternate, Random, Scenarios, or Mix it up. Scenarios ask a question each turn ("Where would Sam go on their honeymoon?", "What would Sam take to a desert island?"). In Deluxe, each round only gets scenarios that fit its category. Add your own to `SCENARIOS` in `cards.py`.
- **Live ranking** – The Chooser places cards along a worst-to-best bar. With Live ranking on (the default), everyone watches the bar fill in as it happens. Turn it off in the lobby to keep the ranking secret until the reveal.
- **Rejoin** – Left by accident or lost connection? The home screen shows a Rejoin button, or join again with the same room code and name to get your seat and score back.
- **Host skips** – While cards are being played, the host can skip a slow player for that turn or skip the whole turn.
- **Fresh decks** – Cards dealt in the room's last game go to the bottom of the deck, so a new game deals cards you haven't just seen.
- **Length** – 1 or 2 rounds (everyone is Chooser once per round). Most points wins.
- **Leaderboard** – The final screen shows points per round, and a room leaderboard tracks wins and points across every game played in that room.

Edit `cards.py` to add your own cards.

## Nasouggle (word game)
A second game on the same server, at `/words` (linked from the NasouNu home screen).
Everyone gets the same 4×4 or 5×5 board of letters. Drag across touching letters (including diagonals), tap them one by one, or type, to find words before the timer runs out. When time is up, words found by more than one player are crossed out (the host can switch this off). The results screen shows every player's words and where each word sits on the board.

- **Points** – 3–4 letters: 1, 5: 2, 6: 3, 7: 5, 8+: 11. The 5×5 board needs 4+ letter words.
- **Dictionary** – `words.txt` is the public-domain ENABLE word list (3–16 letters, about 170,000 words).
- **Rounds** – The host picks 3, 4 or 5 rounds. Points add up across rounds and the final screen crowns the winner.
- Letters flash green for a good word and red for a miss.
- Works solo or with up to 12 players. Players can join or rejoin between rounds.

## NasouTap (category game)
A third game on the same server, at `/tap` (linked from the NasouNu home screen).
Each round has a category and a wheel of 20 letters. On your turn, name something in the category that starts with an open letter before your timer (5, 10 or 15 seconds) runs out. That letter is then locked. Run out of time and you're out. Other players have 6 seconds to challenge an answer that doesn't fit: if most of them do, it's struck, its letter reopens, and whoever said it is out. Last player standing wins the round, and the first to 1, 3 or 5 round wins takes the game.

Edit `CATEGORIES` in `tap.py` to add your own categories.
