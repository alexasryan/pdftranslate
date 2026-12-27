"""Loopback-only test server. Requires ctranslate2, sentencepiece and unpacked
https://argos-net.com/v1/translate-{pair}-1_9.argosmodel files in /tmp/models
for ru_en, en_ru and en_fr. French from Russian uses English as a pivot.
"""
import json
from http.server import BaseHTTPRequestHandler,ThreadingHTTPServer
import ctranslate2
from sentencepiece import SentencePieceProcessor
from functools import lru_cache

models={}
for pair in ('ru_en','en_ru','en_fr'):
    root=f'/tmp/models/translate-{pair}-1_9'
    models[pair]=(ctranslate2.Translator(root+'/model',device='cpu',intra_threads=2),
                  SentencePieceProcessor(model_file=root+'/sentencepiece.model'))

@lru_cache(maxsize=256)
def translate(text,source,target):
    if source==target or not text.strip():return text
    if source=='ru' and target=='fr':return translate(translate(text,'ru','en'),'en','fr')
    model,sp=models[source+'_'+target]
    out=model.translate_batch([sp.encode(text,out_type=str)],beam_size=4,max_decoding_length=512)
    return ''.join(out[0].hypotheses[0]).replace('▁',' ').strip()

class Handler(BaseHTTPRequestHandler):
    def do_POST(self):
        try:
            n=int(self.headers['content-length'])
            if not 0<n<=8192:raise ValueError()
            d=json.loads(self.rfile.read(n))
            txt=translate(d['text'],d['source_lang'],d['target_lang'])
            data=json.dumps({'translated_text':txt}).encode()
            self.send_response(200)
            self.send_header('Content-Type','application/json')
            self.end_headers()
            self.wfile.write(data)
        except Exception as e:
            self.send_error(400,str(e))

ThreadingHTTPServer(('127.0.0.1',7777), Handler).serve_forever()
