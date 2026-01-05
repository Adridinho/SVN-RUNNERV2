require('dotenv').config();
const express = require('express');
const bodyParser = require('body-parser');
const cors = require('cors');
const path = require('path');
const { 
    Client, 
    GatewayIntentBits, 
    EmbedBuilder, 
    Events, 
    ActionRowBuilder, 
    ButtonBuilder, 
    ButtonStyle,
    ModalBuilder,
    TextInputBuilder,
    TextInputStyle
} = require('discord.js');

// --- CONFIGURATION ---
const PORT = process.env.PORT || 3000;
const TOKEN = process.env.BOT_TOKEN; 
const RESULTS_CHANNEL_ID = process.env.CHANNEL_ID; 
const RELEASES_CHANNEL_ID = process.env.RELEASES_CHANNEL_ID;
const UNIT_ROLE_ID = process.env.UNIT_ROLE_ID;

// --- INITIALIZE ---
const app = express();
app.use(cors()); 
app.use(bodyParser.json());
app.use(express.static(__dirname)); 

const client = new Client({
    intents: [
        GatewayIntentBits.Guilds,
        GatewayIntentBits.GuildMessages,
        GatewayIntentBits.MessageContent,
        GatewayIntentBits.GuildMembers,
        GatewayIntentBits.GuildPresences
    ]
});

// ==========================================
// API ENDPOINTS
// ==========================================

// 1. STATS
app.get('/api/members', async (req, res) => {
    try {
        const guild = client.guilds.cache.first(); 
        if (!guild) return res.status(500).json({ error: 'Bot not in server' });
        await guild.members.fetch(); 
        let unitCount = 0;
        if (UNIT_ROLE_ID) {
            const role = guild.roles.cache.get(UNIT_ROLE_ID);
            if (role) unitCount = role.members.size;
        }
        res.json({ count: guild.memberCount, unitCount: unitCount });
    } catch (e) { res.status(500).json({ error: 'Error' }); }
});

// 2. LATEST RELEASE
app.get('/api/release/latest', async (req, res) => {
    try {
        const channel = await client.channels.fetch(RELEASES_CHANNEL_ID);
        if (!channel) return res.status(404).json({ error: 'No channel' });
        const messages = await channel.messages.fetch({ limit: 10 });
        const latest = messages.find(m => m.attachments.size > 0 || m.content.includes('http'));
        if (!latest) return res.status(404).json({ error: 'No releases' });

        let type = 'text';
        let url = '';
        let thumbnail = '';

        if (latest.content.includes('youtube.com') || latest.content.includes('youtu.be')) {
            type = 'youtube';
            const found = latest.content.match(/(https?:\/\/[^\s]+)/g);
            if (found) url = found[0];
        } else if (latest.attachments.size > 0) {
            const attachment = latest.attachments.first();
            url = attachment.url;
            type = attachment.contentType?.startsWith('video') ? 'video' : 'image';
            thumbnail = attachment.url;
        }
        res.json({ author: latest.author.username, content: latest.content, type: type, url: url, thumbnail: thumbnail });
    } catch (e) { res.status(500).json({ error: 'Error' }); }
});

// 3. APPLY (BLUE EMBED)
app.post('/api/apply', async (req, res) => {
    try {
        const { discord, socials, edit, proof, active, extra } = req.body;
        const channel = await client.channels.fetch(RESULTS_CHANNEL_ID);
        const appId = Math.floor(Math.random() * 9000) + 1000;
        const now = new Date();
        const dateString = now.toLocaleDateString() + ' ' + now.toLocaleTimeString();

        // FIND USER ID FOR FOOTER (CRITICAL FOR PARSING LATER)
        const guild = client.guilds.cache.first();
        let userId = "UNKNOWN";
        
        if(guild) {
            await guild.members.fetch(); // Refresh cache
            // Search by username, nickname, or global name
            const member = guild.members.cache.find(m => 
                m.user.username.toLowerCase() === discord.toLowerCase() ||
                (m.nickname && m.nickname.toLowerCase() === discord.toLowerCase()) ||
                (m.user.globalName && m.user.globalName.toLowerCase() === discord.toLowerCase())
            );
            if(member) userId = member.id;
        }

        const embed = new EmbedBuilder()
            .setColor(0x0099FF)
            .setTitle(`ELITE APPLICATION (#${appId})`)
            .setDescription(`**1. What's your Discord tag/@?**\n${discord}\n\n**2. Tiktok/Insta @?**\n${socials}\n\n**3. SUBMIT YOUR EDIT!**\n${edit}\n\n**4. PROOF! (That it's yours)**\n${proof}\n\n**5. Be honest, will you rep/be active in server?**\n${active}\n\n**6. Anything else?**\n${extra}`)
            .setFooter({ text: `User ID: ${userId} • ${dateString}` });

        const buttons = new ActionRowBuilder().addComponents(
            new ButtonBuilder().setCustomId('btn_accept').setLabel('ACCEPT').setStyle(ButtonStyle.Success),
            new ButtonBuilder().setCustomId('btn_decline').setLabel('DECLINE').setStyle(ButtonStyle.Danger)
        );

        await channel.send({ content: `@here NEW APP`, embeds: [embed], components: [buttons] });
        res.json({ success: true });
    } catch (error) {
        console.error(error);
        res.status(500).json({ error: 'Failed' });
    }
});

// ==========================================
// INTERACTION HANDLER (FIXED)
// ==========================================
client.on(Events.InteractionCreate, async interaction => {
    
    // 1. HANDLE BUTTON CLICK (SHOW MODAL)
    if (interaction.isButton()) {
        try {
            const modal = new ModalBuilder();
            const feedbackInput = new TextInputBuilder().setLabel("Message to User").setStyle(TextInputStyle.Paragraph).setRequired(true);

            if (interaction.customId === 'btn_accept') {
                modal.setCustomId('modal_accept').setTitle('Accept Application');
                feedbackInput.setCustomId('feedback_text').setPlaceholder("Welcome to the unit.");
            } else {
                modal.setCustomId('modal_decline').setTitle('Decline Application');
                feedbackInput.setCustomId('feedback_text').setPlaceholder("Reason for denial...");
            }
            modal.addComponents(new ActionRowBuilder().addComponents(feedbackInput));
            
            // Fix: Check if already replied
            if (!interaction.replied && !interaction.deferred) {
                await interaction.showModal(modal);
            }
        } catch (err) {
            console.log("Modal Error (Ignored):", err);
        }
    }

    // 2. HANDLE MODAL SUBMIT
    if (interaction.isModalSubmit()) {
        try {
            const feedback = interaction.fields.getTextInputValue('feedback_text');
            const oldEmbed = interaction.message.embeds[0];
            
            // --- CRITICAL FIX: GRAB ID FROM FOOTER INSTEAD OF TEXT PARSING ---
            const footerText = oldEmbed.footer.text; 
            // Footer format: "User ID: 123456789 • 12/22/2025"
            let targetId = null;
            
            if (footerText.includes("User ID:")) {
                const parts = footerText.split("User ID: ")[1]; // "123456789 • Date"
                targetId = parts.split(" •")[0].trim(); // "123456789"
            }

            console.log(`Processing Application for ID: ${targetId}`);

            let member = null;
            if (targetId && targetId !== "UNKNOWN") {
                try {
                    member = await interaction.guild.members.fetch(targetId);
                } catch (e) {
                    console.log("Member left or invalid ID");
                }
            }

            // --- ACCEPT ---
            if (interaction.customId === 'modal_accept') {
                if (member) {
                    if (UNIT_ROLE_ID) await member.roles.add(UNIT_ROLE_ID).catch(console.error);
                    await member.send(`**ACCEPTED** into SVN.\n\n${feedback}`).catch(() => console.log("DMs Closed"));
                    
                    const newEmbed = EmbedBuilder.from(oldEmbed).setColor(0x00FF00).setFooter({ text: `ACCEPTED by ${interaction.user.tag}` });
                    await interaction.update({ embeds: [newEmbed], components: [] });
                } else {
                    // Force accept visually even if user not found
                    const newEmbed = EmbedBuilder.from(oldEmbed).setColor(0x00FF00).setFooter({ text: `ACCEPTED (User not in server) by ${interaction.user.tag}` });
                    await interaction.update({ embeds: [newEmbed], components: [] });
                }
            } 
            
            // --- DECLINE ---
            else if (interaction.customId === 'modal_decline') {
                if (member) {
                    await member.send(`**DECLINED** from SVN.\n\n${feedback}`).catch(() => console.log("DMs Closed"));
                }
                const newEmbed = EmbedBuilder.from(oldEmbed).setColor(0xFF0000).setFooter({ text: `DECLINED by ${interaction.user.tag}` });
                await interaction.update({ embeds: [newEmbed], components: [] });
            }

        } catch (error) {
            console.error("Interaction Logic Error:", error);
            if (!interaction.replied) {
                await interaction.reply({ content: "❌ Error processing. Check console.", ephemeral: true });
            }
        }
    }
});

// --- ANTI-CRASH (PREVENTS TERMINAL CLOSING) ---
process.on('unhandledRejection', (reason, p) => {
    console.log(' [anti-crash] :: Unhandled Rejection/Catch');
    console.log(reason, p);
});
process.on('uncaughtException', (err, origin) => {
    console.log(' [anti-crash] :: Uncaught Exception/Catch');
    console.log(err, origin);
});
process.on('uncaughtExceptionMonitor', (err, origin) => {
    console.log(' [anti-crash] :: Uncaught Exception/Catch (MONITOR)');
    console.log(err, origin);
});

client.once(Events.ClientReady, c => {
    console.log(`✅ BOT ONLINE: ${c.user.tag}`);
    console.log(`🌍 SERVER RUNNING ON PORT ${PORT}`);
});

client.login(TOKEN);
app.listen(PORT);