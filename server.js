const express = require('express');
const http = require('http');
const socketIo = require('socket.io');
const path = require('path');

const app = express();
const server = http.createServer(app);
const io = socketIo(server, {
  cors: {
    origin: "*",
    methods: ["GET", "POST"]
  }
});

// Serve static files
app.use(express.static(path.join(__dirname)));

app.use('/test', (req, res) => {
  return res.json({message:"server is running"});
})

// Game state
const gameState = {
  players: new Map(),
  bullets: new Map(),
  maxPlayers: 8,
  dummyPlayers: new Map(),
  obstacles: []
};

let bulletIdCounter = 0;
let dummyPlayerCounter = 0;
let allBotsDeadTime = null; // Track when all bots died
const BOT_RESPAWN_DELAY = 6000; // 1 minute in milliseconds

// Collision detection functions
function checkCollisionWithObstacles(position, radius = 0.4) {
  for (let obstacle of gameState.obstacles) {
    const dx = Math.abs(position.x - obstacle.position.x);
    const dz = Math.abs(position.z - obstacle.position.z);
    
    if (dx < (obstacle.size.x / 2 + radius) && dz < (obstacle.size.z / 2 + radius)) {
      return true;
    }
  }
  return false;
}

function checkCollisionWithPlayers(position, excludeId, radius = 0.4) {
  for (let [playerId, player] of gameState.players) {
    if (playerId === excludeId) continue;
    
    const dx = position.x - player.position.x;
    const dz = position.z - player.position.z;
    const distance = Math.sqrt(dx * dx + dz * dz);
    
    if (distance < radius * 2) {
      return true;
    }
  }
  return false;
}

// Dummy player names
const dummyNames = [
  'BotSlayer', 'CyberNinja', 'FragMaster', 'DeathDealer', 
  'ShadowHunter', 'PlasmaGun', 'NightCrawler', 'VoidWalker'
];


// Check if all bots are dead and handle respawn
function checkAndRespawnAllBots() {
  const now = Date.now();
  let allBotsDead = true;
  
  // Check if any bot is alive
  gameState.dummyPlayers.forEach(bot => {
    if (bot.isAlive) {
      allBotsDead = false;
    }
  });
  
  if (allBotsDead && gameState.dummyPlayers.size > 0) {
    // All bots are dead
    if (allBotsDeadTime === null) {
      // First time all bots died, start the timer
      allBotsDeadTime = now;
      console.log('All bots are dead! They will respawn in 1 minute...');
      
      // Notify all players
      io.emit('allBotsDeadMessage', {
        message: 'All bots eliminated! New wave spawning in 1 minute...',
        timeRemaining: 60
      });
    } else if (now - allBotsDeadTime >= BOT_RESPAWN_DELAY) {
      // 1 minute has passed, respawn all bots
      console.log('Respawning all bots...');
      
      gameState.dummyPlayers.forEach((bot, botId) => {
        bot.health = bot.maxHealth;
        bot.isAlive = true;
        bot.position = {
          x: (Math.random() - 0.5) * 15,
          y: 0,
          z: (Math.random() - 0.5) * 15
        };
        bot.rotation = { x: 0, y: Math.random() * Math.PI * 2, z: 0 };
        bot.animation = 'stand';
        bot.isMoving = false;
        bot.lastMoveTime = now;
        bot.lastShot = now;
        
        // Also update the regular players map
        if (gameState.players.has(botId)) {
          const playerBot = gameState.players.get(botId);
          playerBot.health = bot.maxHealth;
          playerBot.isAlive = true;
          playerBot.position = bot.position;
          playerBot.rotation = bot.rotation;
          playerBot.animation = bot.animation;
          playerBot.isMoving = bot.isMoving;
        }
        
        // Broadcast respawn to all clients
        io.emit('playerRespawned', {
          playerId: botId,
          position: bot.position,
          health: bot.health
        });
      });
      
      // Reset the timer
      allBotsDeadTime = null;
      
      // Notify all players
      io.emit('allBotsRespawnedMessage', {
        message: 'New bot wave has spawned!',
        botCount: gameState.dummyPlayers.size
      });
      
      console.log(`Respawned ${gameState.dummyPlayers.size} bots`);
    } else {
      // Still waiting, update countdown every 10 seconds
      const timeRemaining = Math.ceil((BOT_RESPAWN_DELAY - (now - allBotsDeadTime)) / 1000);
      if (timeRemaining % 10 === 0) {
        io.emit('botRespawnCountdown', {
          timeRemaining: timeRemaining
        });
      }
    }
  } else if (!allBotsDead && allBotsDeadTime !== null) {
    // At least one bot is alive again, reset timer
    allBotsDeadTime = null;
  }
}

io.on('connection', (socket) => {
  console.log('Player connected:', socket.id);

  // Handle player join
  socket.on('playerJoin', (playerData) => {
    console.log('Player join request:', playerData);
    
    if (gameState.players.size >= gameState.maxPlayers) {
      console.log('Server full, rejecting player');
      socket.emit('serverFull');
      return;
    }

    const player = {
      id: socket.id,
      position: { x: (Math.random() - 0.5) * 10, y: 0, z: (Math.random() - 0.5) * 10 },
      rotation: { x: 0, y: 0, z: 0 },
      health: 100,
      maxHealth: 100,
      isAlive: true,
      kills: 0,
      deaths: 0,
      weapon: 'blaster',
      lastShot: 0,
      name: playerData.name || `Player${socket.id.substring(0, 6)}`,
      characterType: 'ratamahatta',
      animation: 'stand',
      isMoving: false
    };

    gameState.players.set(socket.id, player);
    console.log('Player added to game state:', player);

    // Send current game state to new player
    const gameStateData = {
      players: Array.from(gameState.players.values()),
      bullets: Array.from(gameState.bullets.values()),
      obstacles: gameState.obstacles,
      yourId: socket.id
    };
    
    console.log('Sending game state to new player:', gameStateData);
    socket.emit('gameState', gameStateData);

    // Notify all other players about new player
    console.log('Broadcasting new player to others');
    socket.broadcast.emit('playerJoined', player);
  });

  // Handle player movement
  socket.on('playerMove', (moveData) => {
    const player = gameState.players.get(socket.id);
    if (player && player.isAlive) {
      // Validate movement on server side
      const canMove = !checkCollisionWithObstacles(moveData.position) && 
                     !checkCollisionWithPlayers(moveData.position, socket.id);
      
      if (canMove) {
        player.position = moveData.position;
        player.rotation = moveData.rotation;
        
        // Detect if player is moving
        const wasMoving = player.isMoving;
        const currentMoving = moveData.isMoving || false;
        
        if (currentMoving !== wasMoving) {
          player.isMoving = currentMoving;
          player.animation = currentMoving ? 'run' : 'stand';
        }
        
        // Broadcast to all other players
        socket.broadcast.emit('playerMoved', {
          id: socket.id,
          position: moveData.position,
          rotation: moveData.rotation,
          isMoving: player.isMoving,
          animation: player.animation
        });
      } else {
        // Send corrected position back to client
        socket.emit('positionCorrection', {
          position: player.position,
          rotation: player.rotation
        });
      }
    }
  });

  // Handle shooting
  socket.on('playerShoot', (shootData) => {
    const player = gameState.players.get(socket.id);
    const now = Date.now();
    
    if (player && player.isAlive && now - player.lastShot > 200) { // Rate limit: 5 shots per second
      player.lastShot = now;
      
      const bulletId = bulletIdCounter++;
      const bullet = {
        id: bulletId,
        playerId: socket.id,
        position: { ...shootData.position },
        direction: { ...shootData.direction },
        speed: 20,
        damage: 25,
        createdAt: now,
        lifetime: 3000 // 3 seconds
      };

      gameState.bullets.set(bulletId, bullet);

      // Broadcast bullet to all players
      io.emit('bulletFired', bullet);
    }
  });

  // Handle player hit
  socket.on('playerHit', (hitData) => {
    const targetPlayer = gameState.players.get(hitData.targetId);
    const shooterPlayer = gameState.players.get(hitData.shooterId);
    
    console.log(`Player hit event received:`, hitData);
    console.log(`Target player:`, targetPlayer ? `${targetPlayer.name} (health: ${targetPlayer.health})` : 'NOT FOUND');
    console.log(`Shooter player:`, shooterPlayer ? shooterPlayer.name : 'NOT FOUND');
    
    if (targetPlayer && shooterPlayer && targetPlayer.isAlive) {
      const previousHealth = targetPlayer.health;
      targetPlayer.health -= hitData.damage;
      
      console.log(`Damage applied: ${previousHealth} -> ${targetPlayer.health}`);
      
      if (targetPlayer.health <= 0) {
        targetPlayer.health = 0;
        targetPlayer.isAlive = false;
        targetPlayer.deaths++;
        shooterPlayer.kills++;
        
        // If it's a dummy player, also update the dummyPlayers map
        if (targetPlayer.isDummy && gameState.dummyPlayers.has(hitData.targetId)) {
          const dummyPlayer = gameState.dummyPlayers.get(hitData.targetId);
          dummyPlayer.health = 0;
          dummyPlayer.isAlive = false;
          dummyPlayer.deaths++;
        }
        
        console.log(`Player ${targetPlayer.name} died!`);
        
        // Immediately remove all bullets from this dead player
        const bulletsToRemove = [];
        gameState.bullets.forEach((bullet, bulletId) => {
          if (bullet.playerId === hitData.targetId) {
            bulletsToRemove.push(bulletId);
          }
        });
        
        // Remove the bullets and notify clients
        bulletsToRemove.forEach(bulletId => {
          gameState.bullets.delete(bulletId);
          io.emit('bulletRemoved', bulletId);
        });
        
        console.log(`Removed ${bulletsToRemove.length} bullets from dead player ${targetPlayer.name}`);
        
        // Notify all players about player death
        io.emit('playerDied', {
          playerId: hitData.targetId,
          killerId: hitData.shooterId,
          killerName: shooterPlayer.name,
          targetName: targetPlayer.name
        });
        
        // Respawn after 3 seconds
        setTimeout(() => {
          if (gameState.players.has(hitData.targetId)) {
            targetPlayer.health = targetPlayer.maxHealth;
            targetPlayer.isAlive = true;
            
            // If it's a dummy player, also update the dummyPlayers map
            if (targetPlayer.isDummy && gameState.dummyPlayers.has(hitData.targetId)) {
              const dummyPlayer = gameState.dummyPlayers.get(hitData.targetId);
              dummyPlayer.health = targetPlayer.maxHealth;
              dummyPlayer.isAlive = true;
            }
            
            // Respawn dummy players in random location
            if (targetPlayer.isDummy) {
              targetPlayer.position = {
                x: (Math.random() - 0.5) * 15,
                y: 0,
                z: (Math.random() - 0.5) * 15
              };
              // Update dummy map position too
              if (gameState.dummyPlayers.has(hitData.targetId)) {
                gameState.dummyPlayers.get(hitData.targetId).position = targetPlayer.position;
              }
            } else {
              targetPlayer.position = {
                x: (Math.random() - 0.5) * 10,
                y: 0,
                z: (Math.random() - 0.5) * 10
              };
            }
            
            io.emit('playerRespawned', {
              playerId: hitData.targetId,
              position: targetPlayer.position,
              health: targetPlayer.health
            });
          }
        }, 3000);
      }
      
      // Broadcast health update
      console.log(`Broadcasting health update for ${targetPlayer.name}: ${targetPlayer.health}/${targetPlayer.maxHealth}`);
      io.emit('playerHealthUpdate', {
        playerId: hitData.targetId,
        health: targetPlayer.health,
        maxHealth: targetPlayer.maxHealth
      });
    } else {
      console.log(`Failed to process hit - targetPlayer: ${!!targetPlayer}, shooterPlayer: ${!!shooterPlayer}, isAlive: ${targetPlayer?.isAlive}`);
    }
  });

  // WebRTC Voice Chat Signaling Events
  socket.on('voice-offer', (data) => {
    // Forward WebRTC offer to target peer
    io.to(data.target).emit('voice-offer', {
      offer: data.offer,
      sender: socket.id
    });
  });

  socket.on('voice-answer', (data) => {
    // Forward WebRTC answer to target peer
    io.to(data.target).emit('voice-answer', {
      answer: data.answer,
      sender: socket.id
    });
  });

  socket.on('voice-ice-candidate', (data) => {
    // Forward ICE candidate to target peer
    io.to(data.target).emit('voice-ice-candidate', {
      candidate: data.candidate,
      sender: socket.id
    });
  });

  socket.on('voice-mute', (data) => {
    // Broadcast mute status to all players
    socket.broadcast.emit('player-muted', {
      playerId: socket.id,
      muted: data.muted
    });
  });

  // Handle disconnection
  socket.on('disconnect', () => {
    console.log('Player disconnected:', socket.id);
    gameState.players.delete(socket.id);
    socket.broadcast.emit('playerLeft', socket.id);
  });
});

// Dummy player AI behavior
function updateDummyPlayers() {
  const now = Date.now();
  
  gameState.dummyPlayers.forEach((dummy, dummyId) => {
    // Skip all AI behavior for dead bots
    if (!dummy.isAlive) return;
    
    // Move dummy players around
    if (now - dummy.lastMoveTime > 1000 + Math.random() * 2000) { // Move every 1-3 seconds
      // Set new target position
      dummy.targetPosition = {
        x: (Math.random() - 0.5) * 20,
        y: 0,
        z: (Math.random() - 0.5) * 20
      };
      dummy.lastMoveTime = now;
    }
    
    // Move towards target
    if (dummy.targetPosition) {
      const dx = dummy.targetPosition.x - dummy.position.x;
      const dz = dummy.targetPosition.z - dummy.position.z;
      const distance = Math.sqrt(dx * dx + dz * dz);
      
      if (distance > 0.5) {
        const speed = 0.05; // Movement speed
        const newX = dummy.position.x + (dx / distance) * speed;
        const newZ = dummy.position.z + (dz / distance) * speed;
        const newPosition = { x: newX, y: dummy.position.y, z: newZ };
        
        // Check for collisions before moving
        const canMove = !checkCollisionWithObstacles(newPosition) && 
                       !checkCollisionWithPlayers(newPosition, dummyId);
        
        if (canMove) {
          dummy.position.x = newX;
          dummy.position.z = newZ;
          
          // Update rotation to face movement direction
          dummy.rotation.y = Math.atan2(dx, dz);
          
          // Set animation state
          dummy.isMoving = true;
          dummy.animation = 'run';
          
          // Broadcast movement
          io.emit('playerMoved', {
            id: dummyId,
            position: dummy.position,
            rotation: dummy.rotation,
            isMoving: dummy.isMoving,
            animation: dummy.animation
          });
        } else {
          // If blocked, choose a new target position
          dummy.targetPosition = {
            x: (Math.random() - 0.5) * 20,
            y: 0,
            z: (Math.random() - 0.5) * 20
          };
        }
      } else {
        // Standing still
        if (dummy.isMoving) {
          dummy.isMoving = false;
          dummy.animation = 'stand';
          
          io.emit('playerMoved', {
            id: dummyId,
            position: dummy.position,
            rotation: dummy.rotation,
            isMoving: dummy.isMoving,
            animation: dummy.animation
          });
        }
      }
    }
    
    // Random shooting at nearby real players - ONLY if bot is alive
    if (dummy.isAlive && now - dummy.lastShot > 2000 + Math.random() * 3000) { // Shoot every 2-5 seconds
      const realPlayers = Array.from(gameState.players.values()).filter(p => !p.isDummy && p.isAlive);
      
      if (realPlayers.length > 0) {
        // Find closest real player
        let closestPlayer = null;
        let closestDistance = Infinity;
        
        realPlayers.forEach(player => {
          const dx = player.position.x - dummy.position.x;
          const dz = player.position.z - dummy.position.z;
          const distance = Math.sqrt(dx * dx + dz * dz);
          
          if (distance < closestDistance && distance < 10) { // Only shoot if within 10 units
            closestDistance = distance;
            closestPlayer = player;
          }
        });
        
        if (closestPlayer) {
          // Calculate direction to target
          const dx = closestPlayer.position.x - dummy.position.x;
          const dy = closestPlayer.position.y - dummy.position.y;
          const dz = closestPlayer.position.z - dummy.position.z;
          const distance = Math.sqrt(dx * dx + dy * dy + dz * dz);
          
          // Add some inaccuracy to make it more realistic
          const accuracy = 0.8 + Math.random() * 0.2; // 80-100% accuracy
          const spread = 0.2 * (1 - accuracy);
          
          const bulletId = bulletIdCounter++;
          
          // Create bullet from gun position (higher than ground)
          const gunHeight = 1.5; // Height of the gun/weapon
          const gunForwardOffset = 0.3; // Offset forward from center
          
          const bullet = {
            id: bulletId,
            playerId: dummyId,
            position: { 
              x: dummy.position.x + Math.sin(dummy.rotation.y) * gunForwardOffset,
              y: dummy.position.y + gunHeight,
              z: dummy.position.z + Math.cos(dummy.rotation.y) * gunForwardOffset
            },
            direction: {
              x: (dx / distance) + (Math.random() - 0.5) * spread,
              y: (dy / distance) + (Math.random() - 0.5) * spread,
              z: (dz / distance) + (Math.random() - 0.5) * spread
            },
            speed: 20,
            damage: 25,
            createdAt: now,
            lifetime: 3000
          };

          gameState.bullets.set(bulletId, bullet);
          dummy.lastShot = now;

          // Broadcast bullet
          io.emit('bulletFired', bullet);
        }
      }
    }
  });
}

// Game loop for bullet physics and cleanup
setInterval(() => {
  const now = Date.now();
  
  // Update dummy players
  updateDummyPlayers();
  
  const bulletsToRemove = [];
  
  gameState.bullets.forEach((bullet, bulletId) => {
    // Note: Dead player bullets are already removed immediately when player dies
    // This loop only handles active bullets from alive players
    
    // Update bullet position
    bullet.position.x += bullet.direction.x * bullet.speed * 0.016; // ~60fps
    bullet.position.y += bullet.direction.y * bullet.speed * 0.016;
    bullet.position.z += bullet.direction.z * bullet.speed * 0.016;
    
    // Check for collisions with players
    let hitDetected = false;
    gameState.players.forEach((player, playerId) => {
      if (playerId === bullet.playerId || !player.isAlive) return; // Don't hit yourself or dead players
      
      const dx = bullet.position.x - player.position.x;
      const dy = bullet.position.y - (player.position.y + 0.8); // Adjust for player height
      const dz = bullet.position.z - player.position.z;
      const distance = Math.sqrt(dx * dx + dy * dy + dz * dz);
      
      if (distance < 0.6) { // Hit radius
        console.log(`Bullet ${bulletId} hit player ${playerId}`);
        
        // Apply damage
        player.health -= bullet.damage;
        console.log(`Player ${playerId} health: ${player.health}`);
        
        if (player.health <= 0) {
          player.health = 0;
          player.isAlive = false;
          player.deaths++;
          
          // If it's a dummy player, also update the dummyPlayers map
          if (player.isDummy && gameState.dummyPlayers.has(playerId)) {
            const dummyPlayer = gameState.dummyPlayers.get(playerId);
            dummyPlayer.health = 0;
            dummyPlayer.isAlive = false;
            dummyPlayer.deaths++;
          }
          
          // Give kill credit to shooter
          const shooter = gameState.players.get(bullet.playerId);
          if (shooter) {
            shooter.kills++;
          }
          
          console.log(`Player ${playerId} died! Killed by ${bullet.playerId}`);
          
          // Remove all bullets fired by the dead player
          const deadPlayerBullets = [];
          gameState.bullets.forEach((b, bId) => {
            if (b.playerId === playerId) {
              deadPlayerBullets.push(bId);
            }
          });
          deadPlayerBullets.forEach(bId => {
            gameState.bullets.delete(bId);
            io.emit('bulletRemoved', bId);
          });
          console.log(`Removed ${deadPlayerBullets.length} bullets from dead player ${playerId}`);
          
          // Notify all players about death
          io.emit('playerDied', {
            playerId: playerId,
            killerId: bullet.playerId,
            killerName: shooter ? shooter.name : 'Unknown',
            targetName: player.name
          });
          
          // Respawn after 3 seconds
          setTimeout(() => {
            if (gameState.players.has(playerId)) {
              player.health = player.maxHealth;
              player.isAlive = true;
              
              // If it's a dummy player, also update the dummyPlayers map
              if (player.isDummy && gameState.dummyPlayers.has(playerId)) {
                const dummyPlayer = gameState.dummyPlayers.get(playerId);
                dummyPlayer.health = player.maxHealth;
                dummyPlayer.isAlive = true;
                dummyPlayer.position = player.position; // Sync position
              }
              
              // Respawn dummy players in random location
              if (player.isDummy) {
                player.position = {
                  x: (Math.random() - 0.5) * 15,
                  y: 0,
                  z: (Math.random() - 0.5) * 15
                };
                // Update dummy map position too
                if (gameState.dummyPlayers.has(playerId)) {
                  gameState.dummyPlayers.get(playerId).position = player.position;
                }
              } else {
                // Respawn real players in random location
                player.position = {
                  x: (Math.random() - 0.5) * 10,
                  y: 0,
                  z: (Math.random() - 0.5) * 10
                };
              }
              
              console.log(`Player ${playerId} respawned at:`, player.position);
              
              io.emit('playerRespawned', {
                playerId: playerId,
                position: player.position,
                health: player.health
              });
            }
          }, 3000);
        }
        
        // Broadcast health update
        io.emit('playerHealthUpdate', {
          playerId: playerId,
          health: player.health,
          maxHealth: player.maxHealth
        });
        
        // Remove bullet after hit
        hitDetected = true;
        bulletsToRemove.push(bulletId);
      }
    });
    
    // Check if bullet should be removed (lifetime expired or out of bounds)
    if (!hitDetected && (now - bullet.createdAt > bullet.lifetime || 
        Math.abs(bullet.position.x) > 50 || 
        Math.abs(bullet.position.z) > 50 ||
        bullet.position.y < -5 || bullet.position.y > 20)) {
      bulletsToRemove.push(bulletId);
    }
  });
  
  // Remove expired bullets
  bulletsToRemove.forEach(bulletId => {
    gameState.bullets.delete(bulletId);
    io.emit('bulletRemoved', bulletId);
  });
  
  // Broadcast updated bullet positions
  if (gameState.bullets.size > 0) {
    io.emit('bulletsUpdate', Array.from(gameState.bullets.values()));
  }
  
  // Check if all bots are dead and handle respawn
  checkAndRespawnAllBots();
}, 16); // ~60fps

// Function to create dummy players (monsters/bots)
function createDummyPlayers() {
  const numberOfBots = 4; // Number of bots to create
  
  for (let i = 0; i < numberOfBots; i++) {
    const dummyId = `bot_${dummyPlayerCounter++}`;
    const dummyPlayer = {
      id: dummyId,
      name: dummyNames[i % dummyNames.length],
      position: {
        x: (Math.random() - 0.5) * 15,
        y: 0,
        z: (Math.random() - 0.5) * 15
      },
      rotation: { x: 0, y: Math.random() * Math.PI * 2, z: 0 },
      health: 100,
      maxHealth: 100,
      isAlive: true,
      isDummy: true,
      kills: 0,
      deaths: 0,
      weapon: 'blaster',
      lastShot: Date.now(),
      characterType: 'ratamahatta',
      animation: 'stand',
      isMoving: false,
      targetPosition: null,
      lastMoveTime: Date.now()
    };
    
    // Add to both regular players map and dummy players map for consistency
    gameState.players.set(dummyId, dummyPlayer);
    gameState.dummyPlayers.set(dummyId, dummyPlayer);
    
    console.log(`Created dummy player: ${dummyPlayer.name} (${dummyId})`);
  }
  
  console.log(`Created ${numberOfBots} dummy players`);
}



const PORT = process.env.PORT || 3005;
server.listen(PORT, () => {
  console.log(`Multiplayer server running on port ${PORT}`);
  console.log(`Game server: http://localhost:${PORT}`);
  
  // Create dummy players after server starts
  createDummyPlayers();
  
  console.log(`Total players in game: ${gameState.players.size}`);
});