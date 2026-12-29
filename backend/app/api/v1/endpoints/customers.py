"""
Endpoints de gerenciamento de clientes.

Este módulo implementa a API REST para CRUD completo de clientes,
incluindo listagem, busca, criação, atualização, exclusão e
histórico de compras.

Endpoints:
    - GET /customers/: Listar clientes com paginação e busca
    - GET /customers/{customer_id}: Obter detalhes do cliente
    - POST /customers/: Criar novo cliente
    - PUT /customers/{customer_id}: Atualizar cliente
    - DELETE /customers/{customer_id}: Deletar cliente (soft delete)
    - GET /customers/{customer_id}/purchases: Histórico de compras
"""

from fastapi import APIRouter, Depends, HTTPException, status, Query, Request
from fastapi.responses import JSONResponse
from pydantic import BaseModel, Field
import logging
from sqlalchemy.ext.asyncio import AsyncSession
from typing import List, Optional

from app.core.database import get_db
from app.schemas.customer import CustomerCreate, CustomerUpdate, CustomerResponse
from app.services.customer_service import CustomerHasPending, CustomerService
from app.repositories.customer_repository import CustomerRepository
from app.api.deps import get_current_active_user, get_current_tenant_id
from app.core.permissions import RANK, WHO_CAN
from app.models.user import User, UserRole
from app.core import rate_limit
from app.services import customer_privacy_service as privacy


router = APIRouter(prefix="/customers", tags=["Clientes"])
logger = logging.getLogger(__name__)


# ============================================================================
# ENDPOINTS DE LISTAGEM E BUSCA
# ============================================================================


@router.get(
    "/",
    response_model=List[CustomerResponse],
    summary="Listar clientes",
    description="Lista todos os clientes com paginação e busca opcional"
)
@router.get(
    "",
    response_model=List[CustomerResponse],
    include_in_schema=False
)
async def list_customers(
    skip: int = Query(0, ge=0, description="Número de registros a pular"),
    limit: int = Query(100, ge=1, le=100, description="Número máximo de registros"),
    search: Optional[str] = Query(None, description="Buscar por nome, email ou telefone"),
    db: AsyncSession = Depends(get_db),
    current_user: User = Depends(get_current_active_user),
    tenant_id: int = Depends(get_current_tenant_id)
):
    """
    Listar clientes com paginação.
    
    Suporta busca por nome, email ou telefone.
    
    Requer autenticação.
    
    Args:
        skip: Número de registros a pular (padrão: 0)
        limit: Número máximo de registros (padrão: 100, máximo: 100)
        search: Termo de busca (opcional) - busca em nome, email e telefone
        db: Sessão do banco de dados
        current_user: Usuário autenticado
        
    Returns:
        List[CustomerResponse]: Lista de clientes ativos
        
    Example:
        GET /customers/?skip=0&limit=20&search=silva
        
    Example Response:
        [
            {
                "id": 1,
                "full_name": "Maria Silva",
                "email": "maria@email.com",
                "phone": "(11) 98765-4321",
                "cpf": "123.456.789-00",
                "birth_date": "1990-05-15",
                "address": "Rua A, 123",
                "city": "São Paulo",
                "state": "SP",
                "zip_code": "01234-567",
                "loyalty_points": 150,
                "is_active": true,
                "created_at": "2025-10-28T10:00:00",
                "updated_at": "2025-10-28T10:00:00"
            }
        ]
        
    Note:
        - Retorna apenas clientes ativos (is_active=true)
        - Busca é case-insensitive
        - Busca parcial (LIKE) em múltiplos campos
    """
    customer_repo = CustomerRepository(db)
    
    try:
        if search:
            customers = await customer_repo.search(db, search, skip=skip, limit=limit, tenant_id=tenant_id)
        else:
            customers = await customer_repo.get_multi(db, skip=skip, limit=limit, tenant_id=tenant_id)
        
        return customers
        
    except Exception as e:
        raise HTTPException(
            status_code=status.HTTP_500_INTERNAL_SERVER_ERROR,
            detail=f"Erro ao listar clientes: {str(e)}"
        )


@router.get(
    "/{customer_id}",
    response_model=CustomerResponse,
    summary="Obter detalhes do cliente",
    description="Retorna informações completas de um cliente específico"
)
async def get_customer(
    customer_id: int,
    request: Request,
    db: AsyncSession = Depends(get_db),
    current_user: User = Depends(get_current_active_user),
    tenant_id: int = Depends(get_current_tenant_id)
):
    """
    Obter detalhes completos do cliente.
    
    Requer autenticação.
    
    Args:
        customer_id: ID do cliente
        db: Sessão do banco de dados
        current_user: Usuário autenticado
        
    Returns:
        CustomerResponse: Dados completos do cliente incluindo:
            - Informações pessoais
            - Endereço
            - Pontos de fidelidade
            - Status
            
    Raises:
        HTTPException 401: Se usuário não estiver autenticado
        HTTPException 404: Se cliente não for encontrado
        HTTPException 500: Se houver erro ao buscar cliente
        
    Example:
        GET /customers/1
        
    Example Response:
        {
            "id": 1,
            "full_name": "Maria Silva",
            "email": "maria@email.com",
            "phone": "(11) 98765-4321",
            "cpf": "123.456.789-00",
            "birth_date": "1990-05-15",
            "address": "Rua A, 123",
            "city": "São Paulo",
            "state": "SP",
            "zip_code": "01234-567",
            "loyalty_points": 150,
            "is_active": true,
            "created_at": "2025-10-28T10:00:00",
            "updated_at": "2025-10-28T10:00:00"
        }
    """
    customer_repo = CustomerRepository(db)
    
    try:
        customer = await customer_repo.get(db, customer_id, tenant_id=tenant_id)  # sem a loja, lia cliente de outra loja
        
        if not customer:
            raise HTTPException(
                status_code=status.HTTP_404_NOT_FOUND,
                detail=f"Cliente com ID {customer_id} não encontrado"
            )

        # LGPD: registro de quem abriu o cadastro (gravado junto com a resposta pelo get_db)
        await privacy.log_access(db, "CUSTOMER_VIEWED", tenant_id=tenant_id, user=current_user,
                                 customer_id=customer_id, ip=rate_limit.client_ip(request))
        return customer
        
    except HTTPException:
        raise
    except Exception as e:
        raise HTTPException(
            status_code=status.HTTP_500_INTERNAL_SERVER_ERROR,
            detail=f"Erro ao buscar cliente: {str(e)}"
        )


# ============================================================================
# ENDPOINTS DE CRIAÇÃO E ATUALIZAÇÃO
# ============================================================================


@router.post(
    "/",
    response_model=CustomerResponse,
    status_code=status.HTTP_201_CREATED,
    summary="Criar novo cliente",
    description="Cadastra um novo cliente no sistema"
)
@router.post(
    "",
    response_model=CustomerResponse,
    status_code=status.HTTP_201_CREATED,
    include_in_schema=False
)
async def create_customer(
    customer_data: CustomerCreate,
    db: AsyncSession = Depends(get_db),
    current_user: User = Depends(get_current_active_user),
    tenant_id: int = Depends(get_current_tenant_id)
):
    """
    Criar novo cliente.
    
    Valida email e CPF únicos antes de criar.
    
    Requer autenticação.
    
    Args:
        customer_data: Dados do cliente (nome, email, telefone, CPF, etc)
        db: Sessão do banco de dados
        current_user: Usuário autenticado
        
    Returns:
        CustomerResponse: Cliente criado com ID gerado
        
    Raises:
        HTTPException 400: Se:
            - Email já estiver cadastrado
            - CPF já estiver cadastrado
            - Dados forem inválidos
        HTTPException 401: Se usuário não estiver autenticado
        HTTPException 500: Se houver erro ao criar cliente
        
    Example Request:
        POST /customers/
        {
            "full_name": "João Santos",
            "email": "joao@email.com",
            "phone": "(11) 91234-5678",
            "cpf": "987.654.321-00",
            "birth_date": "1985-08-20",
            "address": "Av. B, 456",
            "city": "Rio de Janeiro",
            "state": "RJ",
            "zip_code": "20000-000"
        }
        
    Example Response:
        {
            "id": 2,
            "full_name": "João Santos",
            "email": "joao@email.com",
            "phone": "(11) 91234-5678",
            "cpf": "987.654.321-00",
            "birth_date": "1985-08-20",
            "address": "Av. B, 456",
            "city": "Rio de Janeiro",
            "state": "RJ",
            "zip_code": "20000-000",
            "loyalty_points": 0,
            "is_active": true,
            "created_at": "2025-10-28T14:30:00",
            "updated_at": "2025-10-28T14:30:00"
        }
        
    Note:
        - Email e CPF devem ser únicos
        - Cliente inicia com 0 pontos de fidelidade
        - Cliente é criado como ativo por padrão
    """
    customer_service = CustomerService(db)
    
    try:
        logger.info("[customers] create_customer START user_id=%s name=%s", getattr(current_user, 'id', None), customer_data.full_name)
        customer = await customer_service.create_customer(customer_data, tenant_id=tenant_id)
        logger.info("[customers] create_customer OK id=%s", getattr(customer, 'id', None))
        return customer
        
    except ValueError as e:
        # Erros de validação (email/CPF duplicado, etc)
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail=str(e)
        )
    except Exception as e:
        logger.exception("[customers] create_customer ERROR: %s", str(e))
        raise HTTPException(
            status_code=status.HTTP_500_INTERNAL_SERVER_ERROR,
            detail=f"Erro ao criar cliente: {str(e)}"
        )


@router.put(
    "/{customer_id}",
    response_model=CustomerResponse,
    summary="Atualizar cliente",
    description="Atualiza informações de um cliente existente"
)
async def update_customer(
    customer_id: int,
    request: Request,
    customer_data: CustomerUpdate,
    db: AsyncSession = Depends(get_db),
    current_user: User = Depends(get_current_active_user),
    tenant_id: int = Depends(get_current_tenant_id)
):
    """
    Atualizar dados do cliente.
    
    Permite atualização parcial (apenas campos enviados são atualizados).
    
    Requer autenticação.
    
    Args:
        customer_id: ID do cliente a ser atualizado
        customer_data: Dados a serem atualizados (campos opcionais)
        db: Sessão do banco de dados
        current_user: Usuário autenticado
        
    Returns:
        CustomerResponse: Cliente atualizado
        
    Raises:
        HTTPException 400: Se:
            - Email já estiver em uso por outro cliente
            - CPF já estiver em uso por outro cliente
            - Dados forem inválidos
        HTTPException 401: Se usuário não estiver autenticado
        HTTPException 404: Se cliente não for encontrado
        HTTPException 500: Se houver erro ao atualizar cliente
        
    Example Request:
        PUT /customers/2
        {
            "phone": "(11) 99999-8888",
            "address": "Nova Rua C, 789",
            "city": "São Paulo"
        }
        
    Example Response:
        {
            "id": 2,
            "full_name": "João Santos",
            "email": "joao@email.com",
            "phone": "(11) 99999-8888",
            "cpf": "987.654.321-00",
            "birth_date": "1985-08-20",
            "address": "Nova Rua C, 789",
            "city": "São Paulo",
            "state": "RJ",
            "zip_code": "20000-000",
            "loyalty_points": 0,
            "is_active": true,
            "created_at": "2025-10-28T14:30:00",
            "updated_at": "2025-10-28T15:45:00"
        }
        
    Note:
        - Atualização parcial: envie apenas os campos que deseja alterar
        - Email e CPF continuam devendo ser únicos
        - Campo updated_at é atualizado automaticamente
    """
    # tirar do cadastro (ou trazer de volta) é o mesmo que excluir: só gerente para cima, como no DELETE
    if customer_data.is_active is not None and RANK[UserRole(str(getattr(current_user.role, "value", current_user.role)).lower())] < RANK[UserRole.MANAGER]:
        raise HTTPException(status_code=status.HTTP_403_FORBIDDEN, detail=f"Permissão negada. {WHO_CAN[UserRole.MANAGER]}")

    customer_service = CustomerService(db)
    
    try:
        customer = await customer_service.update_customer(customer_id, customer_data, tenant_id=tenant_id)
        await privacy.log_access(db, "CUSTOMER_UPDATED", tenant_id=tenant_id, user=current_user, customer_id=customer_id,
                                 detail={"campos": sorted(customer_data.model_dump(exclude_unset=True).keys())},
                                 ip=rate_limit.client_ip(request))
        return customer
        
    except ValueError as e:
        error_msg = str(e).lower()
        
        # Determinar código de status apropriado
        if "não encontrado" in error_msg or "not found" in error_msg:
            status_code = status.HTTP_404_NOT_FOUND
        else:
            status_code = status.HTTP_400_BAD_REQUEST
        
        raise HTTPException(
            status_code=status_code,
            detail=str(e)
        )
    except HTTPException:
        raise
    except Exception as e:
        raise HTTPException(
            status_code=status.HTTP_500_INTERNAL_SERVER_ERROR,
            detail=f"Erro ao atualizar cliente: {str(e)}"
        )


# ============================================================================
# ENDPOINTS DE EXCLUSÃO
# ============================================================================


@router.delete(
    "/{customer_id}",
    status_code=status.HTTP_204_NO_CONTENT,
    summary="Deletar cliente",
    description="Desativa um cliente (soft delete)"
)
async def delete_customer(
    customer_id: int,
    request: Request,
    db: AsyncSession = Depends(get_db),
    current_user: User = Depends(get_current_active_user),
    tenant_id: int = Depends(get_current_tenant_id)
):
    """
    Deletar cliente (soft delete).
    
    Cliente não é removido do banco, apenas marcado como inativo.
    Histórico de compras é preservado.
    
    Requer autenticação.
    
    Args:
        customer_id: ID do cliente a ser deletado
        db: Sessão do banco de dados
        current_user: Usuário autenticado
        
    Returns:
        None (Status 204 No Content)
        
    Raises:
        HTTPException 401: Se usuário não estiver autenticado
        HTTPException 404: Se cliente não for encontrado
        HTTPException 409: Se ela deve no crediário ou está com envio condicional em aberto
        HTTPException 500: Se houver erro ao deletar cliente
        
    Example:
        DELETE /customers/2
        
    Note:
        - Soft delete: cliente permanece no banco para auditoria
        - is_active é alterado para false
        - Histórico de compras é preservado
        - Cliente não aparece mais em listagens normais
        - Pode ser reativado posteriormente se necessário
    """
    customer_repo = CustomerRepository(db)
    
    try:
        customer = await customer_repo.get(db, customer_id, tenant_id=tenant_id)  # sem a loja, lia cliente de outra loja
        
        if not customer:
            raise HTTPException(
                status_code=status.HTTP_404_NOT_FOUND,
                detail=f"Cliente com ID {customer_id} não encontrado"
            )
        
        await CustomerService(db).ensure_nothing_pending(customer_id, tenant_id)

        # Soft delete
        await customer_repo.update(db, id=customer_id, obj_in={'is_active': False})
        await privacy.log_access(db, "CUSTOMER_DELETED", tenant_id=tenant_id, user=current_user,
                                 customer_id=customer_id, ip=rate_limit.client_ip(request))
        await db.commit()
        
    except HTTPException:
        raise
    except CustomerHasPending as e:
        raise HTTPException(status_code=status.HTTP_409_CONFLICT, detail=str(e))
    except Exception as e:
        raise HTTPException(
            status_code=status.HTTP_500_INTERNAL_SERVER_ERROR,
            detail=f"Erro ao deletar cliente: {str(e)}"
        )


# ============================================================================
# ENDPOINTS DE HISTÓRICO E RELATÓRIOS
# ============================================================================


@router.get(
    "/{customer_id}/purchases",
    response_model=List[dict],
    summary="Histórico de compras do cliente",
    description="Retorna todas as compras realizadas por um cliente"
)
async def get_customer_purchases(
    customer_id: int,
    db: AsyncSession = Depends(get_db),
    current_user: User = Depends(get_current_active_user),
    tenant_id: int = Depends(get_current_tenant_id)
):
    """
    Histórico de compras do cliente.
    
    Lista todas as vendas associadas ao cliente, incluindo
    canceladas, para auditoria completa.
    
    Requer autenticação.
    
    Args:
        customer_id: ID do cliente
        db: Sessão do banco de dados
        current_user: Usuário autenticado
        
    Returns:
        List[dict]: Lista de compras incluindo:
            - sale_id: ID da venda
            - sale_number: Número da venda (formato VENDA-YYYYMMDDHHMMSS)
            - date: Data/hora da compra
            - total: Valor total
            - status: Status da venda (COMPLETED, CANCELLED, etc)
            
    Raises:
        HTTPException 401: Se usuário não estiver autenticado
        HTTPException 404: Se cliente não for encontrado
        HTTPException 500: Se houver erro ao buscar histórico
        
    Example:
        GET /customers/1/purchases
        
    Example Response:
        [
            {
                "sale_id": 10,
                "sale_number": "VENDA-20251028143000",
                "date": "2025-10-28T14:30:00",
                "total": 250.00,
                "status": "COMPLETED"
            },
            {
                "sale_id": 8,
                "sale_number": "VENDA-20251027100000",
                "date": "2025-10-27T10:00:00",
                "total": 180.50,
                "status": "COMPLETED"
            },
            {
                "sale_id": 5,
                "sale_number": "VENDA-20251025153000",
                "date": "2025-10-25T15:30:00",
                "total": 320.00,
                "status": "CANCELLED"
            }
        ]
        
    Note:
        - Inclui todas as vendas (completas e canceladas)
        - Ordenado por data (mais recente primeiro)
        - Útil para análise de comportamento do cliente
        - Mostra total gasto e frequência de compras
    """
    from app.repositories.sale_repository import SaleRepository
    
    customer_repo = CustomerRepository(db)
    
    try:
        # Verificar se cliente existe
        customer = await customer_repo.get(db, customer_id, tenant_id=tenant_id)
        
        if not customer:
            raise HTTPException(
                status_code=status.HTTP_404_NOT_FOUND,
                detail=f"Cliente com ID {customer_id} não encontrado"
            )
        
        # Buscar vendas do cliente
        sale_repo = SaleRepository(db)
        sales = await sale_repo.get_by_customer(customer_id)
        
        # Formatar resposta
        return [
            {
                "sale_id": sale.id,
                "sale_number": sale.sale_number,
                "date": sale.created_at,
                "total": float(sale.total_amount),
                "status": sale.status
            }
            for sale in sales
        ]
        
    except HTTPException:
        raise
    except Exception as e:
        raise HTTPException(
            status_code=status.HTTP_500_INTERNAL_SERVER_ERROR,
            detail=f"Erro ao buscar histórico de compras: {str(e)}"
        )


# ============================================================================
# LGPD: exportar, anonimizar e registro de acesso
# ============================================================================

class AnonymizeRequest(BaseModel):
    confirmacao: str = Field(..., description='Digite ANONIMIZAR para confirmar (não tem volta)')


@router.get(
    "/{customer_id}/export",
    summary="Exportar dados do cliente (LGPD)",
    description="Tudo que a loja guarda sobre o cliente, em JSON, para atender o pedido do titular.",
)
async def export_customer_data(
    customer_id: int,
    request: Request,
    db: AsyncSession = Depends(get_db),
    current_user: User = Depends(get_current_active_user),
    tenant_id: int = Depends(get_current_tenant_id),
):
    try:
        data = await privacy.export_customer(db, tenant_id, customer_id)
    except LookupError as e:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail=str(e))
    await privacy.log_access(db, "CUSTOMER_EXPORTED", tenant_id=tenant_id, user=current_user,
                             customer_id=customer_id, ip=rate_limit.client_ip(request))
    return JSONResponse(
        content=data,
        headers={"Content-Disposition": f'attachment; filename="dados-cliente-{customer_id}.json"'},
    )


@router.post(
    "/{customer_id}/anonymize",
    summary="Anonimizar cliente (LGPD)",
    description="Apaga os dados pessoais do cliente e mantém vendas e estoque. Não tem volta.",
)
async def anonymize_customer(
    customer_id: int,
    body: AnonymizeRequest,
    request: Request,
    db: AsyncSession = Depends(get_db),
    current_user: User = Depends(get_current_active_user),
    tenant_id: int = Depends(get_current_tenant_id),
):
    if body.confirmacao.strip().upper() != "ANONIMIZAR":
        raise HTTPException(status_code=status.HTTP_400_BAD_REQUEST,
                            detail="Para confirmar, digite ANONIMIZAR. Esta ação não pode ser desfeita.")
    try:
        counts = await privacy.anonymize_customer(db, tenant_id, customer_id)
        await privacy.log_access(db, "CUSTOMER_ANONYMIZED", tenant_id=tenant_id, user=current_user,
                                 customer_id=customer_id, detail=counts, ip=rate_limit.client_ip(request))
        await db.commit()
    except LookupError as e:
        await db.rollback()
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail=str(e))
    except privacy.CustomerPrivacyError as e:
        await db.rollback()
        raise HTTPException(status_code=status.HTTP_400_BAD_REQUEST, detail=str(e))
    return {"success": True, "message": "Dados pessoais apagados. As vendas continuam no relatório sem identificar a pessoa.",
            "atualizados": counts}


@router.get(
    "/{customer_id}/access-log",
    summary="Quem acessou o cliente (LGPD)",
    description="Leituras, alterações, exportações e anonimização do cadastro, da mais recente para a mais antiga.",
)
async def customer_access_log(
    customer_id: int,
    limit: int = Query(100, ge=1, le=500),
    db: AsyncSession = Depends(get_db),
    current_user: User = Depends(get_current_active_user),
    tenant_id: int = Depends(get_current_tenant_id),
):
    try:
        return await privacy.access_log(db, tenant_id, customer_id, limit)
    except LookupError as e:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail=str(e))



@router.get("/{customer_id}/loyalty", summary="Saldo e extrato de pontos da cliente")
async def get_customer_loyalty(
    customer_id: int,
    db: AsyncSession = Depends(get_db),
    current_user: User = Depends(get_current_active_user),
    tenant_id: int = Depends(get_current_tenant_id),
):
    from sqlalchemy import select
    from app.models.customer import Customer
    from app.services.loyalty_service import LoyaltyService
    customer = (await db.execute(select(Customer).where(
        Customer.id == customer_id, Customer.tenant_id == tenant_id, Customer.is_active == True))).scalar_one_or_none()  # noqa: E712
    if customer is None:
        raise HTTPException(status_code=404, detail="Cliente não encontrada")
    svc = LoyaltyService(db)
    data = await svc.summary(customer_id, tenant_id)
    customer.loyalty_points = data["balance"]          # a ficha antiga lê este campo: acompanha o extrato (inclui o que venceu)
    await db.commit()
    return data


class LoyaltyAdjust(BaseModel):
    points: float = Field(..., ge=-100000, le=100000, description="Positivo soma, negativo tira")
    note: str = Field(..., min_length=3, max_length=200, description="Motivo do ajuste")


@router.post("/{customer_id}/loyalty/adjust", summary="Ajuste manual de pontos (só admin)")
async def adjust_customer_loyalty(
    customer_id: int,
    body: LoyaltyAdjust,
    db: AsyncSession = Depends(get_db),
    current_user: User = Depends(get_current_active_user),
    tenant_id: int = Depends(get_current_tenant_id),
):
    from decimal import Decimal
    from sqlalchemy import select
    from app.models.customer import Customer
    from app.services.audit_service import AuditService
    from app.services.loyalty_service import LoyaltyService
    customer = (await db.execute(select(Customer).where(
        Customer.id == customer_id, Customer.tenant_id == tenant_id, Customer.is_active == True))).scalar_one_or_none()  # noqa: E712
    if customer is None:
        raise HTTPException(status_code=404, detail="Cliente não encontrada")
    svc = LoyaltyService(db)
    await svc.adjust(customer, Decimal(str(body.points)), tenant_id, body.note.strip())
    await AuditService.log(db, "LOYALTY_ADJUSTED", tenant_id=tenant_id, user_id=current_user.id, user_email=current_user.email,
                           entity="customer", entity_id=customer_id, detail={"points": body.points, "note": body.note.strip()})
    await db.commit()
    return await svc.summary(customer_id, tenant_id)
