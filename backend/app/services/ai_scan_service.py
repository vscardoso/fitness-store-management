"""
Serviço de AI Scan para análise de imagens de produtos.
Utiliza OpenAI GPT-4o Vision API.
"""
import asyncio
import base64
import json
import logging
import re
import time
from typing import Optional, List, Dict, Any
from decimal import Decimal

from sqlalchemy.ext.asyncio import AsyncSession
from sqlalchemy import select, or_, func
from sqlalchemy.orm import selectinload

from app.core.config import settings
from app.models.product import Product
from app.models.entry_item import EntryItem
from app.models.category import Category
from app.schemas.ai import ProductScanResult, DuplicateMatch

logger = logging.getLogger(__name__)



def _clip(text, limit: int):
    """Corta o texto no limite do campo sem cortar palavra no meio (o cadastro tem tamanho máximo por campo)."""
    if text is None:
        return None
    text = str(text).strip()
    if len(text) <= limit:
        return text
    cut = text[:limit]
    for sep in (", ", "; ", " - ", " "):
        i = cut.rfind(sep)
        if i >= limit // 2:
            return cut[:i].rstrip(" ,;-")
    return cut.rstrip(" ,;-")


class AIScanService:
    """Serviço para análise de imagens de produtos com IA."""

    # Prompt otimizado para loja fitness (foco em roupas femininas)
    SCAN_PROMPT_TEMPLATE = """Você é um especialista em produtos fitness, com especialização em moda fitness feminina.
Analise esta imagem de produto e extraia TODAS as informações visíveis com MÁXIMA PRECISÃO.

## CATEGORIAS DISPONÍVEIS:
{categories}

## CONTEXTO DA LOJA:
Esta é uma loja FITNESS com foco principal em **roupas femininas**, mas também vende:
- Roupas masculinas e unissex
- Suplementos alimentares
- Acessórios de treino
- Calçados esportivos
- Perfumaria e cosméticos

## INSTRUÇÕES DETALHADAS:

### 1. **Identificação do Produto**
   - **Nome:** Nome do tipo/modelo SEM cor e tamanho (ex: "Legging Fitness com Recortes Laterais", não "Legging Fitness Preta M")
   - **IMPORTANTE**: Cor e tamanho vão em campos separados, NÃO no nome!
   - **Marca:** Leia logos, etiquetas, tags, bordados
   - **Modelo/Linha:** Se visível (ex: "Essential", "Pro", "Seamless")
   - **Descrição:** Destaque características únicas (recortes, transparências, estampas, tecnologias)

### 2. **Características de Roupas Fitness** (PRIORIDADE)
   - **Tipo:** Top/Cropped/Legging/Short/Conjunto/Sports Bra/Maiô
   - **Cor Principal:** Nome comercial (Preto, Rosa Millennial, Verde Militar)
   - **Cores Secundárias:** Detalhes, costuras, estampas
   - **Tamanho:** PP/P/M/G/GG/XGG (roupas) ou 34-44 (calçados). Se NÃO conseguir identificar, retorne null (não use "Desconhecido")
   - **Material:** Leia etiquetas! (Poliamida, Elastano, Suplex, Dry Fit, Cotton)
   - **Composição:** % se visível (ex: "87% Poliamida, 13% Elastano")
   - **Tecnologia:** Anti-celulite, Modelador, Seamless, UV50+
   - **Gênero:** feminino, masculino, unissex (SEMPRE especifique!)
   - **Estilo:** Fitness, Casual, Yoga, Crossfit, Corrida

### 3. **Características de Suplementos** (se aplicável)
   - **Tipo:** Whey/BCAA/Pre-treino/Vitamina/Barra
   - **Sabor:** Se visível
   - **Quantidade:** Gramas, porções
   - **Marca:** Sempre importante em suplementos

### 4. **Código de Barras**
   - Procure em etiquetas, embalagens, tags
   - Extraia TODOS os dígitos visíveis

### 5. **Categorização Inteligente**
   - Escolha a categoria MAIS ESPECÍFICA da lista
   - Para roupas femininas, seja preciso: "Tops e Blusas Femininas" > "Roupas Femininas"
   - Use hierarquia: específico > genérico

### 6. **Qualidade da Imagem**
   - **excellent:** Nítida, bem iluminada, detalhes legíveis, etiquetas visíveis
   - **good:** Aceitável, consegue identificar produto mas falta alguns detalhes
   - **poor:** Borrada, mal iluminada, difícil identificar
   - **Feedback:** Se poor/good, diga EXATAMENTE o que melhorar

### 7. **Estimativa de Preço**  NOVO
   - **Preço de Custo Estimado (cost_price):** Analise o tipo de produto, marca, qualidade aparente, material
     - Legging fitness básica sem marca: R$ 25-35
     - Legging fitness marca nacional (Lupo, Live, Labellamafia): R$ 40-70
     - Legging fitness marca importada (Nike, Adidas): R$ 80-150
     - Whey proteína 900g marca conhecida: R$ 60-100
     - Top/Sports Bra marca nacional: R$ 25-45
     - Tênis fitness: R$ 100-250
   - **Preço de Venda Sugerido (sale_price):** Aplique markup de 80-120% sobre o custo
     - Produtos sem marca: 80-100% markup
     - Marcas nacionais: 90-110% markup
     - Marcas importadas/premium: 100-120% markup
   - **Justificativa (price_reasoning):** Explique brevemente o raciocínio

## FORMATO DE RESPOSTA (JSON válido):

```json
{{
  "name": "[Tipo] [Marca] [Modelo]",
  "description": "Descrição detalhada destacando características únicas",
  "brand": "Marca exata ou null se não identificável",
  "color": "Nome comercial da cor principal ou null",
  "size": "PP|P|M|G|GG|XGG ou 34-44 ou null se não identificável",
  "gender": "feminino|masculino|unissex",
  "material": "Material principal ou composição, curto (máximo 60 caracteres)",
  "suggested_category": "Nome EXATO da categoria da lista acima",
  "detected_barcode": "código ou null",
  "estimated_cost_price": 45.00,
  "estimated_sale_price": 89.90,
  "price_reasoning": "Legging marca nacional de boa qualidade, material premium",
  "is_supplement": false,
  "is_clothing": true,
  "is_footwear": false,
  "is_accessory": false,
  "is_equipment": false,
  "confidence": 0.0-1.0,
  "image_quality": "excellent|good|poor",
  "image_feedback": "Sugestão específica ou null",
  "warnings": ["Lista de avisos importantes"]
}}
```

## EXEMPLOS DE BOAS RESPOSTAS:

**Exemplo 1 - Legging:**
```json
{{
  "name": "Legging Fitness Cintura Alta com Recortes Laterais",
  "description": "Legging fitness de cintura alta com recortes laterais em tela, tecnologia anti-celulite, costuras reforçadas",
  "brand": "Labellamafia",
  "color": "Preta",
  "size": "M",
  "gender": "feminino",
  "material": "87% Poliamida, 13% Elastano - Suplex",
  "suggested_category": "Leggings e Calças Femininas",
  "detected_barcode": null,
  "estimated_cost_price": 55.00,
  "estimated_sale_price": 109.90,
  "price_reasoning": "Marca nacional premium (Labellamafia), tecnologia anti-celulite, material de qualidade (Suplex). Markup 100%",
  "is_clothing": true,
  "confidence": 0.95,
  "image_quality": "excellent"
}}
```

**Exemplo 2 - Whey:**
```json
{{
  "name": "Whey Protein Concentrado Chocolate 900g",
  "description": "Suplemento proteico concentrado sabor chocolate, 25g de proteína por dose",
  "brand": "Integral Médica",
  "color": "Marrom",
  "size": null,
  "gender": "unissex",
  "material": "Proteína do soro do leite",
  "suggested_category": "Proteínas",
  "estimated_cost_price": 75.00,
  "estimated_sale_price": 149.90,
  "price_reasoning": "Marca conhecida (Integral Médica), porção 900g, suplemento premium. Markup 100%",
  "is_supplement": true,
  "confidence": 0.90
}}
```

## REGRAS CRÍTICAS:
 Seja ESPECÍFICO no nome (não genérico)
 Identifique gênero SEMPRE (feminino é prioridade)
 Use categorias EXATAS da lista
 Leia etiquetas quando visível
 Destaque características únicas na descrição
 **SEMPRE estime preços** baseado no tipo/marca/qualidade do produto
 **Justifique o preço** brevemente (marca, qualidade, material)
 NÃO invente informações que não vê
 NÃO seja genérico ("Roupa" → "Legging Fitness Cintura Alta")
 NÃO use preços genéricos - ANALISE o produto específico

Responda APENAS com o JSON, sem texto adicional."""

    def __init__(self, db: AsyncSession):
        self.db = db

    # Modelo que falhou por indisponibilidade fica de fora por um tempo (em memória do processo): sem isso cada análise
    # esperava 13 s por modelo fora do ar antes de chegar no que funciona (06/11/2026: 30 s por análise; o
    # gemini-3.1-flash-lite respondia em 4 s). Se todos estiverem de fora, tenta todos de novo.
    _model_down_until: Dict[str, float] = {}
    MODEL_COOLDOWN_S = 600

    @classmethod
    def _models_in_order(cls, models: List[str], now: float) -> List[str]:
        up = [m for m in models if cls._model_down_until.get(m, 0) <= now]
        return up or list(models)

    def _call_gemini(self, image_bytes: bytes, media_type: str, prompt: str) -> str:
        try:
            from google import genai
            from google.genai import types
        except ImportError:
            raise RuntimeError("google-genai não instalado. Execute: pip install google-genai")

        # Cada modelo tem 14s: um modelo pendurado não pode gastar os 55s inteiros e impedir o próximo da lista
        client = genai.Client(
            api_key=settings.GEMINI_API_KEY,
            http_options=types.HttpOptions(timeout=10_000),   # 14 s por modelo deixava o 1º scan do dia com mais de 20 s quando o principal caía
        )
        # A cota do plano grátis é por modelo: se um estourar (429), estiver sobrecarregado (503)
        # ou for aposentado (404), tenta o próximo da lista.
        models = [settings.GEMINI_MODEL] + [
            m.strip() for m in settings.GEMINI_FALLBACK_MODELS.split(",")
            if m.strip() and m.strip() != settings.GEMINI_MODEL
        ]
        last_error: Optional[Exception] = None
        import time as _time
        for model in self._models_in_order(models, _time.monotonic()):
            try:
                response = client.models.generate_content(
                    model=model,
                    contents=[
                        types.Part.from_bytes(data=image_bytes, mime_type=media_type),
                        prompt,
                    ],
                    config=types.GenerateContentConfig(
                        # Limita o raciocínio interno — scan de produto não precisa de deep thinking
                        thinking_config=types.ThinkingConfig(thinking_budget=512),
                    ),
                )
                type(self)._model_down_until.pop(model, None)
                return response.text
            except Exception as e:  # noqa: BLE001
                text = str(e)
                if not any(code in text for code in ("429", "500", "503", "504", "404", "RESOURCE_EXHAUSTED", "UNAVAILABLE", "NOT_FOUND", "DEADLINE", "imed out", "Timeout")):
                    raise
                type(self)._model_down_until[model] = _time.monotonic() + self.MODEL_COOLDOWN_S
                logger.warning(f"Gemini {model} indisponível (fica de fora {self.MODEL_COOLDOWN_S // 60} min), tentando o próximo modelo: {text[:160]}")
                last_error = e
        # Todos os modelos Gemini falharam: primeiro o Groq (grátis, rápido), por último o GLM da Z.ai (fila pode atrasar)
        if settings.GROQ_API_KEY:
            try:
                return self._call_groq(image_bytes, media_type, prompt)
            except Exception as e:  # noqa: BLE001
                logger.warning(f"Groq também falhou: {str(e)[:160]}")

        if settings.ZAI_API_KEY:
            try:
                return self._call_zai(image_bytes, media_type, prompt)
            except Exception as e:  # noqa: BLE001
                logger.warning(f"Z.ai também falhou: {str(e)[:160]}")
        raise last_error  # type: ignore[misc]

    def _call_groq(self, image_bytes: bytes, media_type: str, prompt: str) -> str:
        import httpx
        image_data = base64.standard_b64encode(image_bytes).decode("utf-8")
        payload = {
            "model": settings.GROQ_MODEL,
            "messages": [{
                "role": "user",
                "content": [
                    {"type": "text", "text": prompt},
                    {"type": "image_url", "image_url": {"url": f"data:{media_type};base64,{image_data}"}},
                ],
            }],
            "temperature": 0.2,
        }
        last = ""
        for attempt in range(2):
            r = httpx.post(
                f"{settings.GROQ_BASE_URL}/chat/completions",
                headers={"Authorization": f"Bearer {settings.GROQ_API_KEY}"},
                json=payload, timeout=25.0,
            )
            if r.status_code == 200:
                return r.json()["choices"][0]["message"]["content"]
            last = f"{r.status_code} {r.text[:120]}"
            if r.status_code != 429:
                break
            time.sleep(2)
        raise RuntimeError(f"Groq: {last}")

    def _call_zai(self, image_bytes: bytes, media_type: str, prompt: str) -> str:
        import httpx
        image_data = base64.standard_b64encode(image_bytes).decode("utf-8")
        payload = {
            "model": settings.ZAI_MODEL,
            "messages": [{
                "role": "user",
                "content": [
                    {"type": "text", "text": prompt},
                    {"type": "image_url", "image_url": {"url": f"data:{media_type};base64,{image_data}"}},
                ],
            }],
        }
        last = ""
        for attempt in range(5):
            r = httpx.post(
                f"{settings.ZAI_BASE_URL}/chat/completions",
                headers={"Authorization": f"Bearer {settings.ZAI_API_KEY}"},
                json=payload, timeout=40.0,
            )
            if r.status_code == 200:
                return r.json()["choices"][0]["message"]["content"]
            last = f"{r.status_code} {r.text[:120]}"
            if r.status_code != 429:  # 429 = fila do plano grátis: espera e tenta de novo
                break
            time.sleep(3)
        raise RuntimeError(f"Z.ai: {last}")

    def _call_openai(self, image_bytes: bytes, media_type: str, prompt: str) -> str:
        try:
            from openai import OpenAI
        except ImportError:
            raise RuntimeError("openai não instalado. Execute: pip install openai")

        client = OpenAI(api_key=settings.OPENAI_API_KEY)
        image_data = base64.standard_b64encode(image_bytes).decode("utf-8")
        response = client.chat.completions.create(
            model=settings.OPENAI_MODEL,
            max_tokens=settings.OPENAI_MAX_TOKENS,
            messages=[{
                "role": "user",
                "content": [
                    {"type": "text", "text": prompt},
                    {"type": "image_url", "image_url": {
                        "url": f"data:{media_type};base64,{image_data}",
                        "detail": "high",
                    }},
                ],
            }],
        )
        return response.choices[0].message.content

    async def analyze_image(
        self,
        image_bytes: bytes,
        media_type: str,
        *,
        tenant_id: int,
        check_duplicates: bool = True,
        suggest_price: bool = True,
        context: Optional[str] = None,
    ) -> ProductScanResult:
        if not settings.AI_SCAN_ENABLED:
            raise ValueError("AI Scan está desabilitado")

        provider = settings.AI_PROVIDER.lower()

        if provider == "gemini":
            if not settings.GEMINI_API_KEY:
                raise ValueError("GEMINI_API_KEY não configurada em backend/.env")
        else:
            if not settings.OPENAI_API_KEY or settings.OPENAI_API_KEY.startswith("your-"):
                raise ValueError("OPENAI_API_KEY não configurada em backend/.env")

        start_time = time.time()

        categories = await self._get_categories(tenant_id)
        categories_text = ", ".join([c.name for c in categories])
        prompt = self._build_prompt(categories_text, context)

        try:
            if provider == "gemini":
                response_text = await asyncio.wait_for(
                    asyncio.to_thread(self._call_gemini, image_bytes, media_type, prompt),
                    timeout=55.0,
                )
                logger.info(f"Gemini response: {response_text[:500]}...")
            else:
                response_text = await asyncio.wait_for(
                    asyncio.to_thread(self._call_openai, image_bytes, media_type, prompt),
                    timeout=55.0,
                )
                logger.info(f"OpenAI response: {response_text[:500]}...")

            ai_data = self._parse_response(response_text)
            result = await self._enrich_result(
                ai_data, categories, tenant_id, check_duplicates, suggest_price,
            )

            elapsed_ms = int((time.time() - start_time) * 1000)
            logger.info(f"AI Scan ({provider}) completed in {elapsed_ms}ms")
            return result

        except asyncio.TimeoutError:
            logger.error(f"Timeout calling {provider} API (>55s)")
            raise RuntimeError("A IA demorou mais de 55s para responder. Tente novamente.")
        except Exception as e:
            logger.error(f"Error calling {provider} API: {e}", exc_info=True)
            raise RuntimeError(f"Erro ao analisar imagem: {str(e)}")

    def _build_prompt(self, categories_text: str, context: Optional[str] = None) -> str:
        """Constrói o prompt para a API."""
        prompt = self.SCAN_PROMPT_TEMPLATE.format(categories=categories_text)
        if context:
            prompt += f"\n\n## CONTEXTO ADICIONAL:\n{context}"
        return prompt

    def _parse_response(self, response_text: str) -> Dict[str, Any]:
        # Remove markdown code fences (```json ... ```)
        text = re.sub(r'```(?:json)?\s*', '', response_text).strip()

        # Locate start of JSON value (object or array)
        json_start = re.search(r'[\[{]', text)
        if not json_start:
            raise ValueError("Resposta da IA não contém JSON válido")

        try:
            result, _ = json.JSONDecoder().raw_decode(text, json_start.start())
        except json.JSONDecodeError as e:
            logger.error(f"Error parsing JSON: {e}")
            raise ValueError(f"Erro ao parsear resposta da IA: {e}")

        # Se o modelo devolveu uma lista, usa o primeiro item
        if isinstance(result, list):
            if not result:
                raise ValueError("Resposta da IA retornou lista vazia")
            return result[0]
        return result

    async def _get_categories(self, tenant_id: int) -> List[Category]:
        """Busca as categorias ativas da loja."""
        stmt = (
            select(Category)
            .where(Category.is_active == True, Category.tenant_id == tenant_id)
            .order_by(Category.name)
        )
        result = await self.db.execute(stmt)
        return list(result.scalars().all())

    async def _enrich_result(
        self,
        ai_data: Dict[str, Any],
        categories: List[Category],
        tenant_id: int,
        check_duplicates: bool,
        suggest_price: bool,
    ) -> ProductScanResult:
        """
        Enriquece o resultado da IA com dados adicionais.

        Args:
            ai_data: Dados brutos da IA
            categories: Lista de categorias disponíveis
            tenant_id: ID do tenant
            check_duplicates: Se deve buscar duplicados
            suggest_price: Se deve sugerir preço

        Returns:
            ProductScanResult completo
        """
        # Match de categoria
        category_id, category_name = self._match_category(
            ai_data.get("suggested_category", ""),
            categories
        )

        # Gerar SKU único
        suggested_sku = await self._generate_sku(
            ai_data.get("brand"),
            ai_data.get("name", "PRODUTO"),
            ai_data.get("color"),
            ai_data.get("size"),
            tenant_id,
        )

        # Buscar duplicados
        duplicates: List[DuplicateMatch] = []
        if check_duplicates:
            # Log dos dados usados para busca de duplicados
            logger.info(f"Searching duplicates with: name='{ai_data.get('name')}', "
                        f"brand='{ai_data.get('brand')}', color='{ai_data.get('color')}', "
                        f"size='{ai_data.get('size')}', barcode='{ai_data.get('detected_barcode')}', "
                        f"category_id={category_id}")

            duplicates = await self._find_duplicates(
                ai_data.get("name", ""),
                ai_data.get("brand"),
                ai_data.get("color"),
                ai_data.get("size"),
                ai_data.get("detected_barcode"),
                tenant_id,
                category_id=category_id,  # Passar categoria para melhor detecção
            )

        # Sugerir preço
        cost_price = None
        sale_price = None
        markup = None
        price_reasoning = None

        if suggest_price:
            pricing = await self._suggest_pricing(
                category_name,
                ai_data.get("brand"),
                ai_data.get("is_supplement", False),
                tenant_id,
                ai_estimated_cost=ai_data.get("estimated_cost_price"),
                ai_estimated_sale=ai_data.get("estimated_sale_price"),
                ai_reasoning=ai_data.get("price_reasoning"),
            )
            cost_price = pricing.get("cost_price")
            sale_price = pricing.get("sale_price")
            markup = pricing.get("markup")
            price_reasoning = pricing.get("reasoning")

        # Construir warnings
        warnings = ai_data.get("warnings", [])
        if ai_data.get("image_quality") == "poor":
            warnings.append("Qualidade da imagem baixa - resultados podem ser imprecisos")
        if duplicates:
            warnings.append(f"Encontrados {len(duplicates)} produtos similares")

        return ProductScanResult(
            name=_clip(ai_data.get("name", "Produto sem nome"), 255),
            description=ai_data.get("description"),
            brand=_clip(ai_data.get("brand"), 100),
            color=_clip(ai_data.get("color"), 50),
            size=_clip(ai_data.get("size"), 20),
            gender=_clip(ai_data.get("gender"), 20),
            material=_clip(ai_data.get("material"), 100),
            suggested_category=category_name,
            suggested_category_id=category_id,
            suggested_sku=suggested_sku,
            detected_barcode=ai_data.get("detected_barcode"),
            suggested_cost_price=cost_price,
            suggested_sale_price=sale_price,
            markup_percentage=markup,
            price_reasoning=price_reasoning,
            is_supplement=ai_data.get("is_supplement", False),
            is_clothing=ai_data.get("is_clothing", False),
            is_footwear=ai_data.get("is_footwear", False),
            is_accessory=ai_data.get("is_accessory", False),
            is_equipment=ai_data.get("is_equipment", False),
            confidence=ai_data.get("confidence", 0.5),
            image_quality=ai_data.get("image_quality", "good"),
            image_feedback=ai_data.get("image_feedback"),
            possible_duplicates=duplicates,
            warnings=warnings,
        )

    def _match_category(
        self,
        suggested_name: str,
        categories: List[Category]
    ) -> tuple[Optional[int], str]:
        """
        Casa a categoria sugerida com uma categoria existente.

        Args:
            suggested_name: Nome sugerido pela IA
            categories: Lista de categorias disponíveis

        Returns:
            Tupla (category_id, category_name)
        """
        if not suggested_name or not categories:
            return None, suggested_name or "Sem categoria"

        suggested_lower = suggested_name.lower().strip()

        # Match exato
        for cat in categories:
            if cat.name.lower() == suggested_lower:
                return cat.id, cat.name

        # Match parcial
        for cat in categories:
            if suggested_lower in cat.name.lower() or cat.name.lower() in suggested_lower:
                return cat.id, cat.name

        # Sem match - retorna sugestão original
        return None, suggested_name

    async def _generate_sku(
        self,
        brand: Optional[str],
        name: str,
        color: Optional[str],
        size: Optional[str],
        tenant_id: int,
    ) -> str:
        """
        Gera um SKU único para o produto.

        Formato: MARCA-NOME-COR-TAM-XXX

        Args:
            brand: Marca do produto
            name: Nome do produto
            color: Cor do produto
            size: Tamanho do produto
            tenant_id: ID do tenant

        Returns:
            SKU único gerado
        """
        # Limpar e formatar componentes
        def clean(s: str) -> str:
            if not s:
                return ""
            # Remove acentos e caracteres especiais
            import unicodedata
            s = unicodedata.normalize('NFKD', s).encode('ASCII', 'ignore').decode('ASCII')
            # Remove espaços e caracteres não alfanuméricos
            s = re.sub(r'[^A-Za-z0-9]', '', s)
            return s.upper()[:6]

        parts = []

        if brand:
            parts.append(clean(brand)[:4])

        parts.append(clean(name)[:6])

        if color:
            parts.append(clean(color)[:3])

        if size:
            parts.append(clean(size)[:3])

        base_sku = "-".join(parts) if parts else "PROD"

        # Verificar unicidade e adicionar contador
        # NOTA: sku é uma property do Product, precisa buscar via variantes
        counter = 1
        candidate = f"{base_sku}-{counter:03d}"

        from app.models.product_variant import ProductVariant
        
        stmt = select(func.count(ProductVariant.id)).where(
            ProductVariant.sku == candidate,
            ProductVariant.is_active == True,
        )
        
        result = await self.db.execute(stmt)
        count = result.scalar() or 0

        while count > 0 and counter <= 999:
            counter += 1
            candidate = f"{base_sku}-{counter:03d}"
            
            stmt = select(func.count(ProductVariant.id)).where(
                ProductVariant.sku == candidate,
                ProductVariant.is_active == True,
            )
            
            result = await self.db.execute(stmt)
            count = result.scalar() or 0

        if counter > 999:
            # Fallback com timestamp
            import time
            return f"{base_sku}-{int(time.time()) % 10000}"

        return candidate

    async def _find_duplicates(
        self,
        name: str,
        brand: Optional[str],
        color: Optional[str],
        size: Optional[str],
        barcode: Optional[str],
        tenant_id: int,
        category_id: Optional[int] = None,
    ) -> List[DuplicateMatch]:
        """
        Busca produtos similares no banco usando múltiplas estratégias.

        Estratégias de busca (em ordem de prioridade):
        1. Combinação exata: marca + cor + tamanho (95% match)
        2. Combinação parcial: marca + cor OU marca + tamanho (85% match)
        3. Mesma categoria + cor + tamanho (80% match)
        4. Nome similar (fallback)

        Args:
            name: Nome do produto
            brand: Marca
            color: Cor
            size: Tamanho
            barcode: Código de barras (não utilizado atualmente)
            tenant_id: ID do tenant
            category_id: ID da categoria (opcional)

        Returns:
            Lista de possíveis duplicados
        """
        duplicates: List[DuplicateMatch] = []
        seen_ids: set = set()  # Evitar duplicatas na lista

        def add_duplicate(product: Product, score: float, reason: str):
            """Helper para adicionar duplicado evitando repetições."""
            if product.id not in seen_ids:
                seen_ids.add(product.id)
                total_stock = sum(inv.quantity for inv in (product.inventory or []))
                
                # Buscar custo da primeira variante ativa
                variant_cost = None
                for variant in product.variants:
                    if variant.is_active and variant.cost_price:
                        variant_cost = float(variant.cost_price)
                        break
                
                duplicates.append(DuplicateMatch(
                    product_id=product.id,
                    product_name=product.name,
                    sku=product.sku,
                    similarity_score=score,
                    reason=reason,
                    current_stock=total_stock,
                    cost_price=variant_cost,
                ))

        base_conditions = [
            Product.tenant_id == tenant_id,
            Product.is_active == True,
        ]

        # ESTRATÉGIA 1: Combinação exata marca + cor + tamanho (95%)
        # NOTA: Busca por código de barras removida pois Product.barcode é uma property que sempre retorna None
        # NOTA: color e size são properties do Product, precisamos buscar via variantes
        if brand and color and size and len(duplicates) < 5:
            stmt = select(Product).options(
                selectinload(Product.variants),
                selectinload(Product.inventory),
            ).where(
                *base_conditions,
                func.lower(Product.brand) == brand.lower(),
            ).limit(10)
            result = await self.db.execute(stmt)

            for product in result.scalars().all():
                # Buscar nas variantes por cor e tamanho
                for variant in product.variants:
                    if not variant.is_active:
                        continue
                    if (variant.color and variant.color.lower() == color.lower() and
                        variant.size and variant.size.lower() == size.lower()):
                        add_duplicate(product, 0.95, "Mesma marca, cor e tamanho")
                        break

        # ESTRATÉGIA 3a: Marca + cor (sem tamanho) - 85%
        if brand and color and len(duplicates) < 5:
            stmt = select(Product).options(
                selectinload(Product.variants),
                selectinload(Product.inventory),
            ).where(
                *base_conditions,
                func.lower(Product.brand) == brand.lower(),
            ).limit(10)
            result = await self.db.execute(stmt)

            for product in result.scalars().all():
                # Buscar nas variantes por cor
                for variant in product.variants:
                    if not variant.is_active:
                        continue
                    if variant.color and variant.color.lower() == color.lower():
                        add_duplicate(product, 0.85, "Mesma marca e cor")
                        break

        # ESTRATÉGIA 3b: Marca + tamanho (sem cor) - 85%
        if brand and size and len(duplicates) < 5:
            stmt = select(Product).options(
                selectinload(Product.variants),
                selectinload(Product.inventory),
            ).where(
                *base_conditions,
                func.lower(Product.brand) == brand.lower(),
            ).limit(10)
            result = await self.db.execute(stmt)

            for product in result.scalars().all():
                # Buscar nas variantes por tamanho
                for variant in product.variants:
                    if not variant.is_active:
                        continue
                    if variant.size and variant.size.lower() == size.lower():
                        add_duplicate(product, 0.85, "Mesma marca e tamanho")
                        break

        # ESTRATÉGIA 4: Categoria + cor + tamanho (80%)
        if category_id and color and size and len(duplicates) < 5:
            stmt = select(Product).options(
                selectinload(Product.variants),
                selectinload(Product.inventory),
            ).where(
                *base_conditions,
                Product.category_id == category_id,
            ).limit(10)
            result = await self.db.execute(stmt)

            for product in result.scalars().all():
                # Buscar nas variantes por cor e tamanho
                for variant in product.variants:
                    if not variant.is_active:
                        continue
                    if (variant.color and variant.color.lower() == color.lower() and
                        variant.size and variant.size.lower() == size.lower()):
                        add_duplicate(product, 0.80, "Mesma categoria, cor e tamanho")
                        break

        # ESTRATÉGIA 5: Nome similar (fallback)
        if name and len(duplicates) < 5:
            # Buscar por palavras-chave do nome (mais flexível que substring)
            name_words = [w.lower() for w in name.split() if len(w) > 3][:3]

            if name_words:
                # Busca por cada palavra-chave
                for keyword in name_words:
                    if len(duplicates) >= 5:
                        break

                    search_pattern = f"%{keyword}%"
                    stmt = select(Product).options(
                        selectinload(Product.variants),
                        selectinload(Product.inventory),
                    ).where(
                        *base_conditions,
                        Product.name.ilike(search_pattern),
                    ).limit(5)

                    result = await self.db.execute(stmt)

                    for product in result.scalars().all():
                        score = self._calculate_similarity(
                            name, brand, color, size,
                            product.name, product.brand, product.color, product.size,
                        )

                        if score >= 0.5:  # Threshold mais baixo para nome
                            reason_parts = []
                            if name.lower() in product.name.lower() or product.name.lower() in name.lower():
                                reason_parts.append("Nome similar")
                            if brand and product.brand and brand.lower() == product.brand.lower():
                                reason_parts.append("Mesma marca")
                            if color and product.color and color.lower() == product.color.lower():
                                reason_parts.append("Mesma cor")
                            if size and product.size and size.lower() == product.size.lower():
                                reason_parts.append("Mesmo tamanho")

                            add_duplicate(product, score, ", ".join(reason_parts) or "Produto similar")

        # Ordenar por score (maior primeiro)
        duplicates.sort(key=lambda d: d.similarity_score, reverse=True)

        # Log para debug
        if duplicates:
            logger.info(f"Found {len(duplicates)} potential duplicates: {[d.product_name for d in duplicates]}")

        return duplicates[:5]

    def _calculate_similarity(
        self,
        name1: str, brand1: Optional[str], color1: Optional[str], size1: Optional[str],
        name2: str, brand2: Optional[str], color2: Optional[str], size2: Optional[str],
    ) -> float:
        """Calcula score de similaridade entre dois produtos."""
        score = 0.0
        weights = {"name": 0.4, "brand": 0.3, "color": 0.15, "size": 0.15}

        # Nome (40%)
        if name1 and name2:
            name1_lower = name1.lower()
            name2_lower = name2.lower()
            if name1_lower == name2_lower:
                score += weights["name"]
            elif name1_lower in name2_lower or name2_lower in name1_lower:
                score += weights["name"] * 0.8

        # Marca (30%)
        if brand1 and brand2:
            if brand1.lower() == brand2.lower():
                score += weights["brand"]

        # Cor (15%)
        if color1 and color2:
            if color1.lower() == color2.lower():
                score += weights["color"]

        # Tamanho (15%)
        if size1 and size2:
            if size1.upper() == size2.upper():
                score += weights["size"]

        return min(score, 1.0)

    async def _suggest_pricing(
        self,
        category_name: str,
        brand: Optional[str],
        is_supplement: bool,
        tenant_id: int,
        ai_estimated_cost: Optional[float] = None,
        ai_estimated_sale: Optional[float] = None,
        ai_reasoning: Optional[str] = None,
    ) -> Dict[str, Any]:
        """
        Sugere preço baseado em estimativa da IA + histórico da loja.

        Prioridade:
        1. Se IA sugeriu preços → usar como base
        2. Se há produtos similares na loja → calcular média
        3. Fallback → markup padrão sobre estimativa da IA
        4. Último caso → valores padrão do sistema

        Args:
            category_name: Nome da categoria
            brand: Marca do produto
            is_supplement: Se é suplemento
            tenant_id: ID do tenant
            ai_estimated_cost: Preço de custo estimado pela IA
            ai_estimated_sale: Preço de venda estimado pela IA
            ai_reasoning: Justificativa da IA para os preços

        Returns:
            Dict com cost_price, sale_price, markup, reasoning
        """
        # PRIORIDADE 1: IA sugeriu preços → usar como base
        if ai_estimated_cost and ai_estimated_sale:
            markup = ((ai_estimated_sale - ai_estimated_cost) / ai_estimated_cost) * 100 if ai_estimated_cost > 0 else 0
            reasoning = ai_reasoning or "Estimativa baseada em análise visual da IA"
            
            # Tentar ajustar com histórico da loja
            similar_prices = await self._get_similar_prices(brand, tenant_id)
            if similar_prices:
                avg_cost, avg_sale = similar_prices
                # Ponderar: 70% IA + 30% histórico
                adjusted_cost = (ai_estimated_cost * 0.7) + (avg_cost * 0.3)
                adjusted_sale = (ai_estimated_sale * 0.7) + (avg_sale * 0.3)
                markup = ((adjusted_sale - adjusted_cost) / adjusted_cost) * 100 if adjusted_cost > 0 else 0
                
                return {
                    "cost_price": round(adjusted_cost, 2),
                    "sale_price": round(adjusted_sale, 2),
                    "markup": round(markup, 1),
                    "reasoning": f"{reasoning}. Ajustado com média da sua loja (70% IA + 30% histórico)",
                }
            
            return {
                "cost_price": round(ai_estimated_cost, 2),
                "sale_price": round(ai_estimated_sale, 2),
                "markup": round(markup, 1),
                "reasoning": reasoning,
            }

        # PRIORIDADE 2: Buscar produtos similares na loja
        similar_prices = await self._get_similar_prices(brand, tenant_id)
        if similar_prices:
            avg_cost, avg_sale = similar_prices
            markup = ((avg_sale - avg_cost) / avg_cost) * 100 if avg_cost > 0 else 0
            return {
                "cost_price": round(avg_cost, 2),
                "sale_price": round(avg_sale, 2),
                "markup": round(markup, 1),
                "reasoning": "Baseado em produtos similares da sua loja",
            }

        # PRIORIDADE 3: Usar apenas uma estimativa da IA (sem par completo)
        if ai_estimated_cost or ai_estimated_sale:
            default_markup = settings.AI_DEFAULT_MARKUP
            
            if ai_estimated_cost:
                cost = ai_estimated_cost
                sale = cost * (1 + default_markup / 100)
                reasoning = f"Custo estimado pela IA, markup padrão {default_markup}%"
            else:
                sale = ai_estimated_sale
                cost = sale / (1 + default_markup / 100)
                reasoning = f"Preço de venda estimado pela IA, markup padrão {default_markup}%"
            
            markup = ((sale - cost) / cost) * 100 if cost > 0 else 0
            return {
                "cost_price": round(cost, 2),
                "sale_price": round(sale, 2),
                "markup": round(markup, 1),
                "reasoning": reasoning,
            }

        # FALLBACK FINAL: Valores padrão do sistema (último recurso)
        default_markup = settings.AI_DEFAULT_MARKUP
        base_cost = 45.00 if is_supplement else 35.00
        sale_price = base_cost * (1 + default_markup / 100)

        return {
            "cost_price": base_cost,
            "sale_price": round(sale_price, 2),
            "markup": default_markup,
            "reasoning": f"️ Valores padrão do sistema (markup {default_markup}%) - sem estimativa da IA ou histórico",
        }

    async def _get_similar_prices(
        self,
        brand: Optional[str],
        tenant_id: int,
    ) -> Optional[tuple[float, float]]:
        """
        Busca preços médios de produtos similares na loja.

        Args:
            brand: Marca do produto
            tenant_id: ID do tenant

        Returns:
            Tuple (avg_cost, avg_sale) ou None se não encontrar
        """
        # Buscar produtos similares (sem usar properties em queries)
        conditions = [
            Product.tenant_id == tenant_id,
            Product.is_active == True,
            # só produtos que já tiveram entrada (preço real de compra); `is_catalog` é só "publicado no site"
            Product.id.in_(select(EntryItem.product_id).where(EntryItem.tenant_id == tenant_id, EntryItem.is_active == True)),  # noqa: E712
        ]

        if brand:
            conditions.append(Product.brand.ilike(f"%{brand}%"))

        # Buscar produtos com variantes carregadas
        stmt = select(Product).options(
            selectinload(Product.variants),
        ).where(*conditions).limit(20)
        
        result = await self.db.execute(stmt)
        products = result.scalars().all()

        if not products:
            return None

        # Coletar preços das variantes ativas
        from app.models.product_variant import ProductVariant
        
        costs = []
        prices = []
        
        for product in products:
            # Usar base_price do produto pai para preço de venda
            if product.base_price:
                prices.append(float(product.base_price))
            
            # Buscar custo da primeira variante ativa
            for variant in product.variants:
                if variant.is_active and variant.cost_price:
                    costs.append(float(variant.cost_price))
                    break  # Apenas uma variante por produto

        if not costs or not prices:
            return None

        avg_cost = sum(costs) / len(costs)
        avg_price = sum(prices) / len(prices)

        return (avg_cost, avg_price)

    async def check_status(self) -> Dict[str, Any]:
        """Verifica status do serviço de IA."""
        provider = settings.AI_PROVIDER.lower()
        if provider == "gemini":
            model = settings.GEMINI_MODEL
            has_key = bool(settings.GEMINI_API_KEY)
        else:
            model = settings.OPENAI_MODEL
            has_key = bool(settings.OPENAI_API_KEY)
        return {
            "enabled": settings.AI_SCAN_ENABLED,
            "provider": provider,
            "model": model,
            "has_api_key": has_key,
        }
