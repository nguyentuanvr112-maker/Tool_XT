const axios = require('axios');
const cheerio = require('cheerio');

async function testDangNhapPage() {
    try {
        console.log('Fetching https://forum.ngocrongonline.com/app/dang-nhap ...');
        const res = await axios.get('https://forum.ngocrongonline.com/app/dang-nhap', {
            headers: {
                'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Safari/537.36'
            },
            maxRedirects: 5
        });
        console.log('Status:', res.status);
        console.log('Final URL:', res.request.res.responseUrl || res.config.url);
        const $ = cheerio.load(res.data);
        console.log('Title:', $('title').text());
        console.log('Forms:', $('form').length);
        $('form').each((i, el) => {
            console.log(`Form ${i}: action=${$(el).attr('action')}, method=${$(el).attr('method')}`);
            console.log('Inputs:', $(el).find('input, select, button').map((_, inp) => `${$(inp).attr('name')}=${$(inp).attr('type') || $(inp).prop('tagName')} (id=${$(inp).attr('id')})`).get());
        });
        
        console.log('Images src:');
        $('img').each((i, el) => {
            const src = $(el).attr('src');
            if (src && (src.includes('captcha') || src.includes('Capcha') || src.includes('code') || src.includes('php'))) {
                console.log(`Captcha Img: ${src}`);
            }
        });

    } catch (err) {
        console.error('Error fetching dang-nhap:', err.message, err.response ? err.response.status : '');
    }
}

testDangNhapPage();
